// UPDATE HANDOFF ENTRY. A published Host updater activates the target package
// and then imports THIS file from it into its own running process; only this
// URL is cache-busted, so any relative import would resolve to a module the
// old process may already hold from its older package (mixed versions:
// beta.21 -> Beta failed on `syncStorageDirectory`). Keep this file's static
// closure to node: built-ins only; tool_scripts/check_update_handoff_closure.mjs
// and test-p299-update-handoff-closure.mjs enforce it.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import {
  fchmodSync,
  fchownSync,
  openSync,
  closeSync,
  fsyncSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Same value as HOST_STORAGE_FAMILIES["node-npm-runtime-identity.json"] in
// storage-layout.mjs (pinned by test-p299-update-handoff-closure.mjs).
export const RUNTIME_IDENTITY_STORAGE_PATH = "state/installation/node-npm-runtime-identity.json";
// Same pointer as compatibilityPointer() in lifecycle-compatibility.mjs.
const COMPATIBILITY_POINTER = "lifecycle-compatibility.json";

const RUNTIME_INVARIANTS = [
  "node_path", "node_realpath", "node_version", "node_abi", "npm_cli_path",
  "npm_cli_realpath", "npm_version", "platform", "architecture",
  "toolchain_identity_digest",
];
const HOST_INVARIANTS = [
  "launch_domain", "user", "stack_name", "port", "config_dir", "stack_root",
  "log_dir", "host_log", "service_label", "stack_kind", "production",
];
const PROTECTED_ENVIRONMENT_KEYS = new Set([
  "OYSTERUN_NODE_BIN",
  "OYSTERUN_NPM_CLI",
  "OYSTERUN_NODE_NPM_IDENTITY_PATH",
  "OYSTERUN_UPDATE_REGISTRY_STATE_PATH",
  "OYSTERUN_UPDATE_REGISTRY_URL",
  "OYSTERUN_STACKS_DIR",
  "OYSTERUN_EXPECTED_CLOUD_URL",
  "OYSTERUN_BACKEND_URL",
  "OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST",
  "OYSTERUN_MANAGED_TUNNEL_DOMAIN",
  "PATH",
]);
const ISOLATION_ENV_FIELDS = Object.freeze([
  ["expected_cloud_url", "OYSTERUN_EXPECTED_CLOUD_URL"],
  ["backend_url", "OYSTERUN_BACKEND_URL"],
  ["managed_tunnel_bootstrap_host", "OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST"],
  ["managed_tunnel_domain", "OYSTERUN_MANAGED_TUNNEL_DOMAIN"],
]);
const PRODUCTION_IP_DIGEST_DOMAIN = "oysteruncore-boundary:v1:ip:";
const BLOCKED_PRODUCTION_IP_DIGEST_SET = new Set([
  "7e5f48956e651856dc952f7ec5f387210393d2539e50a0acf1aeb19d644dbaee",
  "7187aad80a5788a03154b292b2d3f8cc2249df2b24c25cc05f58faf9b3d6a45a",
  "99548cc0a914cd03d777c9ae9a0c7a2841d79455c121ba8b270e2bdd3f886cc0",
  "4e4d8d02b00147b6ceefaed40021c2e723b8b506c2d8bcf299595f623b120ce3",
]);
const PRODUCTION_CLOUD_AND_RELAY_HOSTS = new Set([
  "api.oysterun.com",
  "oysterun.com",
  "www.oysterun.com",
  "tunnel.oysterun.com",
  "bootstrap.tunnel.oysterun.com",
  "stun.tunnel.oysterun.com",
  "turn.tunnel.oysterun.com",
]);
const PROTECTED_TOP_LEVEL_KEYS = new Set([
  "Label",
  "ProgramArguments",
  "WorkingDirectory",
  "EnvironmentVariables",
  "RunAtLoad",
  "KeepAlive",
  "ThrottleInterval",
  "StandardOutPath",
  "StandardErrorPath",
]);
const FORBIDDEN_DEFINITION_KEY = /(token|password|authorization|cookie|secret|credential)/i;

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeTrimmedString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeIsolationHostname(rawHost) {
  const value = normalizeTrimmedString(rawHost);
  if (!value) return null;
  if (/[\s/:@?#\\]/.test(value) || value.includes("://")) return null;
  const cleaned = value.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!cleaned) return null;
  if (isIP(cleaned)) return cleaned;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function isLoopbackIsolationHost(host) {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

function isBlockedProductionIsolationHost(host, env = process.env) {
  if (!host) return false;
  const candidate = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : host;
  if (
    PRODUCTION_CLOUD_AND_RELAY_HOSTS.has(candidate) ||
    candidate.endsWith(".tunnel.oysterun.com")
  ) {
    return true;
  }
  const digest = createHash("sha256")
    .update(`${PRODUCTION_IP_DIGEST_DOMAIN}${candidate}`)
    .digest("hex");
  if (BLOCKED_PRODUCTION_IP_DIGEST_SET.has(digest)) return true;
  const rawExtra = normalizeTrimmedString(env?.OYSTERUN_BLOCKED_PROD_IPS);
  if (rawExtra) {
    for (const part of rawExtra.split(",")) {
      const normalized = normalizeTrimmedString(part)?.toLowerCase().replace(/^\[|\]$/g, "");
      if (normalized && normalized === candidate) return true;
    }
  }
  return false;
}

function normalizeNonProductionOrigin(rawUrl, label, env = process.env) {
  const value = normalizeTrimmedString(rawUrl);
  if (!value) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid http(s) origin URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must use https (or loopback http)`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== "/")) {
    throw new Error(`${label} must be an origin URL without credentials, path, query, or fragment`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host || isBlockedProductionIsolationHost(host, env)) {
    throw new Error(`${label} must never target production Oysterun Cloud or Relay`);
  }
  if (parsed.protocol === "http:" && !isLoopbackIsolationHost(host)) {
    throw new Error(`${label} over http is restricted to loopback hosts`);
  }
  return parsed.origin.toLowerCase();
}

export function normalizeAndValidateServiceIsolation(isolation, { production = false, stackKind = "custom", env = process.env } = {}) {
  if (isolation === undefined || isolation === null) return null;
  if (!isPlainObject(isolation)) {
    throw new Error("service isolation configuration must be an object");
  }
  const rawExpected = normalizeTrimmedString(isolation.expected_cloud_url);
  const rawBackend = normalizeTrimmedString(isolation.backend_url);
  const rawBootstrap = normalizeTrimmedString(isolation.managed_tunnel_bootstrap_host);
  const rawDomain = normalizeTrimmedString(isolation.managed_tunnel_domain);
  if (!rawExpected && !rawBackend && !rawBootstrap && !rawDomain) {
    return null;
  }
  if (production === true || stackKind !== "custom") {
    throw new Error("production or non-custom service definition forbids non-production Cloud/Managed isolation overrides");
  }
  if (!rawExpected) {
    throw new Error("non-production service isolation requires OYSTERUN_EXPECTED_CLOUD_URL alongside backend/Managed overrides");
  }
  if (!rawBackend) {
    throw new Error("non-production service isolation requires OYSTERUN_BACKEND_URL matching OYSTERUN_EXPECTED_CLOUD_URL");
  }
  const expectedCloudUrl = normalizeNonProductionOrigin(rawExpected, "OYSTERUN_EXPECTED_CLOUD_URL", env);
  const backendUrl = normalizeNonProductionOrigin(rawBackend, "OYSTERUN_BACKEND_URL", env);
  if (backendUrl !== expectedCloudUrl) {
    throw new Error("non-production service isolation mismatch: OYSTERUN_BACKEND_URL does not match OYSTERUN_EXPECTED_CLOUD_URL");
  }
  if (Boolean(rawBootstrap) !== Boolean(rawDomain)) {
    throw new Error("non-production Managed Tunnel overrides require both OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST and OYSTERUN_MANAGED_TUNNEL_DOMAIN");
  }
  let bootstrapHost = null;
  let managedDomain = null;
  if (rawBootstrap && rawDomain) {
    bootstrapHost = normalizeIsolationHostname(rawBootstrap);
    if (!bootstrapHost || isBlockedProductionIsolationHost(bootstrapHost, env)) {
      throw new Error("OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST must be a valid non-production hostname");
    }
    managedDomain = normalizeIsolationHostname(rawDomain);
    if (!managedDomain || isBlockedProductionIsolationHost(managedDomain, env)) {
      throw new Error("OYSTERUN_MANAGED_TUNNEL_DOMAIN must be a valid non-production hostname");
    }
  }
  return {
    expected_cloud_url: expectedCloudUrl,
    backend_url: backendUrl,
    managed_tunnel_bootstrap_host: bootstrapHost,
    managed_tunnel_domain: managedDomain,
  };
}

export function extractNonProductionServiceIsolation(environment = process.env, { production = false, stackKind = "custom" } = {}) {
  if (production === true || stackKind !== "custom") {
    return null;
  }
  const raw = {};
  let anyPresent = false;
  for (const [field, envKey] of ISOLATION_ENV_FIELDS) {
    const value = normalizeTrimmedString(environment?.[envKey]);
    if (value) {
      raw[field] = value;
      anyPresent = true;
    } else {
      raw[field] = null;
    }
  }
  if (!anyPresent) return null;
  return normalizeAndValidateServiceIsolation(raw, { production, stackKind, env: environment });
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function assertAbsolute(value, label) {
  if (typeof value !== "string" || !isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path`);
  }
}

function isInside(parent, child) {
  const relation = relative(resolve(parent), resolve(child));
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function encodeValue(value, indent) {
  const pad = "  ".repeat(indent);
  if (typeof value === "string") return `${pad}<string>${xmlEscape(value)}</string>`;
  if (typeof value === "boolean") return `${pad}<${value ? "true" : "false"}/>`;
  if (Number.isInteger(value)) return `${pad}<integer>${value}</integer>`;
  if (Array.isArray(value)) {
    return [`${pad}<array>`, ...value.map((entry) => encodeValue(entry, indent + 1)), `${pad}</array>`].join("\n");
  }
  if (isPlainObject(value)) {
    const lines = [`${pad}<dict>`];
    for (const key of Object.keys(value).sort()) {
      if (FORBIDDEN_DEFINITION_KEY.test(key)) {
        throw new Error(`service definition contains prohibited secret-bearing key: ${key}`);
      }
      lines.push(`${"  ".repeat(indent + 1)}<key>${xmlEscape(key)}</key>`);
      lines.push(encodeValue(value[key], indent + 1));
    }
    lines.push(`${pad}</dict>`);
    return lines.join("\n");
  }
  throw new Error("service definition contains an unsupported value");
}

function validateBundle(bundle) {
  if (bundle?.schema_version !== 1) throw new Error("service render bundle schema is invalid");
  if (!isPlainObject(bundle.artifact) || !isPlainObject(bundle.host) ||
      !isPlainObject(bundle.runtime) || !isPlainObject(bundle.update) ||
      !isPlainObject(bundle.provider_resolution) || !isPlainObject(bundle.version_owned)) {
    throw new Error("service render bundle is incomplete");
  }
  for (const [key, value] of Object.entries({
    package_root: bundle.artifact.package_root,
    package_realpath: bundle.artifact.package_realpath,
    config_dir: bundle.host.config_dir,
    stack_root: bundle.host.stack_root,
    log_dir: bundle.host.log_dir,
    host_log: bundle.host.host_log,
    node_path: bundle.runtime.node_path,
    node_realpath: bundle.runtime.node_realpath,
    npm_cli_path: bundle.runtime.npm_cli_path,
    npm_cli_realpath: bundle.runtime.npm_cli_realpath,
  })) assertAbsolute(value, key);
  if (bundle.runtime.identity_path !== undefined && ![
    join(bundle.host.config_dir, "node-npm-runtime-identity.json"),
    join(bundle.host.config_dir, RUNTIME_IDENTITY_STORAGE_PATH),
  ].includes(bundle.runtime.identity_path)) throw new Error("service runtime identity path escapes its Host storage layout");
  if (bundle.update.state_path !== null && bundle.update.state_path !== undefined) {
    assertAbsolute(bundle.update.state_path, "update_state_path");
  }
  if (!Number.isInteger(bundle.host.port) || bundle.host.port <= 0 || bundle.host.port > 65535) {
    throw new Error("service render bundle requires a valid Host port");
  }
  if (bundle.update.state_path && !isInside(bundle.host.config_dir, bundle.update.state_path)) {
    throw new Error("update state path escapes the Host config boundary");
  }
  if (!isInside(bundle.host.log_dir, bundle.host.host_log)) {
    throw new Error("Host log path escapes the stack log boundary");
  }
  if (!Array.isArray(bundle.provider_resolution.path_entries) ||
      bundle.provider_resolution.path_entries.some((entry) => typeof entry !== "string" || !isAbsolute(entry))) {
    throw new Error("provider PATH entries are invalid");
  }
  for (const source of [bundle.provider_resolution.environment, bundle.version_owned.environment]) {
    if (!isPlainObject(source)) throw new Error("service environment input must be an object");
    for (const key of Object.keys(source)) {
      if (PROTECTED_ENVIRONMENT_KEYS.has(key)) {
        throw new Error(`service environment attempts to replace protected invariant: ${key}`);
      }
    }
  }
  if (!isPlainObject(bundle.version_owned.top_level)) {
    throw new Error("version-owned service definition fields must be an object");
  }
  for (const key of Object.keys(bundle.version_owned.top_level)) {
    if (PROTECTED_TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`service definition attempts to replace protected invariant: ${key}`);
    }
  }
  normalizeAndValidateServiceIsolation(bundle.isolation, {
    production: bundle.host.production,
    stackKind: bundle.host.stack_kind,
  });
}

// P659: the definition PATH holds only Oysterun-owned folders: the persisted
// Node's folder (run_oysterun_host.sh needs it to start) and the fixed system
// folders. Provider CLI folders are resolved by run_oysterun_host.sh at every
// launch, so installing, moving or removing a provider CLI never changes the
// definition. provider_resolution.path_entries stays in the bundle schema for
// older and newer renderers but no longer feeds the definition.
export const SERVICE_DEFINITION_SYSTEM_PATH = Object.freeze([
  "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
]);

export function serviceDefinitionLaunchPathEntries(nodePath) {
  assertAbsolute(nodePath, "node_path");
  return [...new Set([dirname(nodePath), ...SERVICE_DEFINITION_SYSTEM_PATH])];
}

// P659: the only definition field that belongs to the user's machine rather
// than to Oysterun. A preflight that finds only these fields changed rewrites
// the definition; any other changed, missing or extra field is refused.
export const SERVICE_DEFINITION_ENVIRONMENT_DERIVED_FIELDS = Object.freeze(["EnvironmentVariables.PATH"]);

function definitionFieldValues(definition) {
  const fields = new Map();
  if (!isPlainObject(definition)) return fields;
  for (const [key, value] of Object.entries(definition)) {
    if (key === "EnvironmentVariables" && isPlainObject(value)) {
      for (const [envKey, envValue] of Object.entries(value)) fields.set(`${key}.${envKey}`, JSON.stringify(envValue));
    } else fields.set(key, JSON.stringify(value));
  }
  return fields;
}

// Field names only, never values: the result is printed and audited.
export function compareServiceDefinitionFields(installed, rendered, {
  environmentDerived = SERVICE_DEFINITION_ENVIRONMENT_DERIVED_FIELDS,
} = {}) {
  const before = definitionFieldValues(installed);
  const after = definitionFieldValues(rendered);
  const changed = [...new Set([...before.keys(), ...after.keys()])].sort()
    .filter((field) => before.get(field) !== after.get(field));
  const derived = new Set(environmentDerived);
  const owned = changed.filter((field) => !derived.has(field));
  return {
    kind: changed.length === 0 ? "equal" : owned.length ? "owned_field_changed" : "environment_drift",
    changed_fields: changed,
    owned_fields: owned,
  };
}

function mergeEnvironment(bundle) {
  const environment = {
    OYSTERUN_NODE_BIN: bundle.runtime.node_path,
    OYSTERUN_NPM_CLI: bundle.runtime.npm_cli_path,
    OYSTERUN_NODE_NPM_IDENTITY_PATH: bundle.runtime.identity_path || `${bundle.host.config_dir}/node-npm-runtime-identity.json`,
    PATH: serviceDefinitionLaunchPathEntries(bundle.runtime.node_path).join(":"),
    ...(bundle.provider_resolution.environment || {}),
    ...(bundle.version_owned.environment || {}),
  };
  if (bundle.update.state_path) {
    environment.OYSTERUN_UPDATE_REGISTRY_STATE_PATH = bundle.update.state_path;
  }
  if (bundle.update.registry_url) {
    environment.OYSTERUN_UPDATE_REGISTRY_URL = bundle.update.registry_url;
  }
  if (bundle.host.production !== true) {
    environment.OYSTERUN_STACKS_DIR = dirname(bundle.host.stack_root);
    const isolation = normalizeAndValidateServiceIsolation(bundle.isolation, {
      production: bundle.host.production,
      stackKind: bundle.host.stack_kind,
    });
    if (isolation) {
      environment.OYSTERUN_EXPECTED_CLOUD_URL = isolation.expected_cloud_url;
      environment.OYSTERUN_BACKEND_URL = isolation.backend_url;
      if (isolation.managed_tunnel_bootstrap_host && isolation.managed_tunnel_domain) {
        environment.OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST = isolation.managed_tunnel_bootstrap_host;
        environment.OYSTERUN_MANAGED_TUNNEL_DOMAIN = isolation.managed_tunnel_domain;
      }
    }
  }
  for (const key of Object.keys(environment)) {
    if (environment[key] === null || environment[key] === undefined) delete environment[key];
    else if (typeof environment[key] !== "string") {
      throw new Error(`service environment value must be a string: ${key}`);
    }
  }
  return environment;
}

export function renderServiceDefinition(bundle, { compatibility = true } = {}) {
  validateBundle(bundle);
  const executable = `${bundle.artifact.package_root}/tool_scripts/run_oysterun_host.sh`;
  if (!isInside(bundle.artifact.package_root, executable)) {
    throw new Error("service startup executable escapes the verified target package");
  }
  const definition = {
    Label: bundle.host.service_label,
    ProgramArguments: [
      executable,
      "--stack",
      bundle.host.stack_name,
      ...(bundle.host.stack_kind === "custom" ? ["--port", String(bundle.host.port)] : []),
    ],
    WorkingDirectory: bundle.artifact.package_root,
    EnvironmentVariables: mergeEnvironment(bundle),
    RunAtLoad: bundle.version_owned.run_at_load,
    KeepAlive: bundle.version_owned.keep_alive,
    ThrottleInterval: bundle.version_owned.throttle_interval,
    StandardOutPath: bundle.host.host_log,
    StandardErrorPath: bundle.host.host_log,
    ...(bundle.version_owned.top_level || {}),
  };
  if (!isInside(bundle.host.log_dir, definition.StandardOutPath) ||
      !isInside(bundle.host.log_dir, definition.StandardErrorPath)) {
    throw new Error("service log destination escapes the stack log boundary");
  }
  const body = encodeValue(definition, 0);
  const bytes = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">', body, '</plist>', '',
  ].join("\n");
  const rendered = { definition, bytes, sha256: sha256(bytes) };
  return compatibility ? applyInstalledCompatibility(rendered, bundle) : rendered;
}

// compatibilityRender() returns the base render when no compatibility pointer
// is installed. Otherwise it runs in a fresh Node process that loads this
// package's own lifecycle-compatibility.mjs closure consistently, never a
// module an older running process already holds.
function applyInstalledCompatibility(rendered, bundle) {
  if (!existsSync(join(resolve(bundle.host.config_dir), COMPATIBILITY_POINTER))) return rendered;
  const compatibilityModule = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "lifecycle-compatibility.mjs")).href;
  const script = `import { compatibilityRender } from ${JSON.stringify(compatibilityModule)};
let input = ""; process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const { base, bundle } = JSON.parse(input);
try { process.stdout.write(JSON.stringify({ ok: true, rendered: compatibilityRender(base, bundle) })); }
catch (error) { process.stdout.write(JSON.stringify({ ok: false, message: error.message })); }`;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    input: JSON.stringify({ base: rendered, bundle }),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
  });
  const result = JSON.parse(output);
  if (!result.ok) throw new Error(result.message);
  return result.rendered;
}

export function assertServiceMigrationInvariants(source, target) {
  validateBundle(source);
  validateBundle(target);
  for (const field of HOST_INVARIANTS) {
    if (source.host[field] !== target.host[field]) throw new Error(`service migration invariant changed: ${field}`);
  }
  for (const field of RUNTIME_INVARIANTS) {
    if (source.runtime[field] !== target.runtime[field]) throw new Error(`service migration invariant changed: ${field}`);
  }
  for (const field of ["registry_authority", "registry_url", "state_path"]) {
    if (source.update[field] !== target.update[field]) throw new Error(`service migration invariant changed: ${field}`);
  }
  const sourceIso = normalizeAndValidateServiceIsolation(source.isolation, {
    production: source.host.production,
    stackKind: source.host.stack_kind,
  });
  const targetIso = normalizeAndValidateServiceIsolation(target.isolation, {
    production: target.host.production,
    stackKind: target.host.stack_kind,
  });
  for (const [field] of ISOLATION_ENV_FIELDS) {
    if ((sourceIso?.[field] ?? null) !== (targetIso?.[field] ?? null)) {
      throw new Error(`service migration invariant changed: isolation.${field}`);
    }
  }
  return true;
}

function walkDiff(source, target, path, diff) {
  if (isPlainObject(source) && isPlainObject(target)) {
    const keys = new Set([...Object.keys(source), ...Object.keys(target)]);
    for (const key of [...keys].sort()) {
      const childPath = path ? `${path}.${key}` : key;
      if (!Object.hasOwn(source, key)) diff.added.push({ path: childPath });
      else if (!Object.hasOwn(target, key)) diff.removed.push({ path: childPath });
      else walkDiff(source[key], target[key], childPath, diff);
    }
    return;
  }
  if (JSON.stringify(source) !== JSON.stringify(target)) diff.changed.push({ path });
}

export function structuralServiceDefinitionDiff(source, target) {
  const diff = { added: [], removed: [], changed: [] };
  walkDiff(source, target, "", diff);
  return diff;
}

// Same operation as syncStorageDirectory() in atomic-file.mjs.
function syncDirectory(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeAtomic(path, bytes, metadata = { mode: 0o644 }) {
  mkdirSync(dirname(path), { recursive: true, mode:0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, bytes);
    if (Number.isInteger(metadata.uid) && Number.isInteger(metadata.gid))
      fchownSync(fd, metadata.uid, metadata.gid);
    fchmodSync(fd, metadata.mode);
    fsyncSync(fd);
    closeSync(fd);fd=undefined;
    renameSync(temporary, path);
    syncDirectory(dirname(path));
  } finally {
    if(fd!==undefined)closeSync(fd);
    rmSync(temporary, { force: true });
  }
}

export function writeRenderedServiceDefinition({ definitionPath, rendered }) {
  if (!rendered?.bytes || sha256(rendered.bytes) !== rendered.sha256) {
    throw new Error("complete rendered service definition is required");
  }
  let metadata = { mode: 0o644 };
  if (existsSync(definitionPath)) {
    const stat = lstatSync(definitionPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("service definition must be a regular non-symlink file");
    }
    metadata = { mode: stat.mode & 0o777, uid: stat.uid, gid: stat.gid };
  }
  writeAtomic(definitionPath, rendered.bytes, metadata);
  if (sha256(readFileSync(definitionPath)) !== rendered.sha256) {
    throw new Error("installed service definition failed target equality");
  }
  return { state: "target", target_sha256: rendered.sha256 };
}

export function snapshotServiceDefinition({ definitionPath, snapshotPath }) {
  const existed = existsSync(definitionPath);
  let bytes = null;
  let metadata = null;
  if (existed) {
    const stat = lstatSync(definitionPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("service definition must be a regular non-symlink file");
    bytes = readFileSync(definitionPath);
    metadata = { mode: stat.mode & 0o777, uid: stat.uid, gid: stat.gid, size: stat.size };
  }
  const snapshot = {
    schema_version: 1,
    definition_path: resolve(definitionPath),
    existed,
    sha256: existed ? sha256(bytes) : null,
    bytes_base64: existed ? bytes.toString("base64") : null,
    metadata,
  };
  writeAtomic(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  return snapshot;
}

function observedState({ definitionPath, snapshot, rendered }) {
  if (!existsSync(definitionPath)) return "absent";
  const stat = lstatSync(definitionPath);
  if (!stat.isFile() || stat.isSymbolicLink()) return "unexpected";
  const digest = sha256(readFileSync(definitionPath));
  if (snapshot.existed && digest === snapshot.sha256) return "source";
  if (digest === rendered.sha256) return "target";
  return "unexpected";
}

export function inspectServiceDefinition({ definitionPath, snapshot, rendered }) {
  const state = observedState({ definitionPath, snapshot, rendered });
  return { state, source_sha256: snapshot.sha256, target_sha256: rendered.sha256 };
}

export function commitServiceDefinitionMigration({
  definitionPath,
  snapshot,
  rendered,
  candidateBytes = rendered?.bytes,
  beforeCommit = null,
} = {}) {
  if (resolve(definitionPath) !== snapshot?.definition_path) throw new Error("service definition snapshot path mismatch");
  if (candidateBytes !== rendered?.bytes || sha256(candidateBytes) !== rendered?.sha256) {
    throw new Error("candidate service definition does not exactly match the target renderer");
  }
  const initialState = observedState({ definitionPath, snapshot, rendered });
  if (initialState !== (snapshot.existed ? "source" : "absent")) {
    throw new Error("installed service definition changed after snapshot");
  }
  if (beforeCommit) beforeCommit();
  const recheckedState = observedState({ definitionPath, snapshot, rendered });
  if (recheckedState !== initialState) throw new Error("installed service definition changed immediately before commit");
  writeAtomic(definitionPath, candidateBytes, snapshot.metadata || { mode: 0o644 });
  const committedState = observedState({ definitionPath, snapshot, rendered });
  // A release may leave the service definition unchanged. observedState gives
  // the source match precedence, so equal source/target bytes satisfy both.
  if (committedState !== "target" &&
      !(committedState === "source" && snapshot.sha256 === rendered.sha256)) {
    throw new Error("installed service definition failed post-commit target equality");
  }
  if (snapshot.metadata) {
    const committed = lstatSync(definitionPath);
    if ((committed.mode & 0o777) !== snapshot.metadata.mode ||
        committed.uid !== snapshot.metadata.uid || committed.gid !== snapshot.metadata.gid) {
      throw new Error("installed service definition metadata changed during commit");
    }
  }
  return { state: "target", source_sha256: snapshot.sha256, target_sha256: rendered.sha256 };
}

// P881 fix-r3: scoped environment keys permitted when injecting pre-P881
// rollback compatibility into a restored service definition (never PATH or
// any protected/credential invariant).
const ROLLBACK_COMPAT_ENVIRONMENT_KEYS = Object.freeze(["OYSTERUN_TMUX_COMMAND", "TERMINFO_DIRS"]);

function validateRollbackCompatEnvironmentOverrides(environmentOverrides) {
  if (!environmentOverrides || typeof environmentOverrides !== "object") return [];
  const entries = [];
  for (const [key, value] of Object.entries(environmentOverrides)) {
    if (value === null || value === undefined || value === "") continue;
    if (!ROLLBACK_COMPAT_ENVIRONMENT_KEYS.includes(key)) {
      throw new Error(`rollback service environment override key is not permitted: ${key}`);
    }
    if (typeof value !== "string" || /[\n\r\0]/.test(value)) {
      throw new Error(`rollback service environment override value must be a single-line string: ${key}`);
    }
    if (key === "OYSTERUN_TMUX_COMMAND") {
      assertAbsolute(value, "OYSTERUN_TMUX_COMMAND");
    }
    entries.push([key, value]);
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

export function applyRollbackEnvironmentOverridesToPlistBytes(bytes, environmentOverrides) {
  const entries = validateRollbackCompatEnvironmentOverrides(environmentOverrides);
  const sourceBuffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), "utf8");
  if (entries.length === 0) {
    return { bytes: sourceBuffer, sha256: sha256(sourceBuffer), appliedKeys: [] };
  }
  const xml = sourceBuffer.toString("utf8");
  const envDictRe = /(<key>EnvironmentVariables<\/key>\s*<dict>)([\s\S]*?)(<\/dict>)/;
  const selfClosingEnvDictRe = /([ \t]*)<key>EnvironmentVariables<\/key>\s*<dict\s*\/>/;
  const match = xml.match(envDictRe);
  let updatedXml;

  if (match) {
    const [fullMatch, openTag, innerBody, closeTag] = match;
    let updatedInner = innerBody;
    for (const [key, value] of entries) {
      const escapedKey = xmlEscape(key);
      const escapedVal = xmlEscape(value);
      const keyPattern = new RegExp(
        `([ \\t]*)<key>${escapedKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<\\/key>\\s*<string>[\\s\\S]*?<\\/string>`,
        "g"
      );
      if (keyPattern.test(updatedInner)) {
        // Callback replacer keeps literal $&, $', $`, $1, $$ untouched.
        updatedInner = updatedInner.replace(
          keyPattern,
          (_m, indent) => `${indent}<key>${escapedKey}</key>\n${indent}<string>${escapedVal}</string>`
        );
      } else {
        const indentMatch = updatedInner.match(/\n([ \t]+)<key>/);
        const itemIndent = indentMatch ? indentMatch[1] : "    ";
        const trailingMatch = updatedInner.match(/(\n[ \t]*)$/);
        const suffix = trailingMatch ? trailingMatch[1] : "\n  ";
        const prefix = trailingMatch
          ? updatedInner.slice(0, updatedInner.length - suffix.length)
          : updatedInner;
        const inserted = `\n${itemIndent}<key>${escapedKey}</key>\n${itemIndent}<string>${escapedVal}</string>`;
        updatedInner = `${prefix}${inserted}${suffix}`;
      }
    }
    updatedXml = xml.replace(fullMatch, () => `${openTag}${updatedInner}${closeTag}`);
  } else if (selfClosingEnvDictRe.test(xml)) {
    updatedXml = xml.replace(selfClosingEnvDictRe, (_m, keyIndent) => {
      const itemIndent = `${keyIndent}  `;
      const body = entries
        .map(([k, v]) => `${itemIndent}<key>${xmlEscape(k)}</key>\n${itemIndent}<string>${xmlEscape(v)}</string>`)
        .join("\n");
      return `${keyIndent}<key>EnvironmentVariables</key>\n${keyIndent}<dict>\n${body}\n${keyIndent}</dict>`;
    });
  } else {
    const lastDictClose = xml.lastIndexOf("</dict>");
    if (lastDictClose < 0) {
      throw new Error("service definition plist is missing root dictionary");
    }
    const keyIndent = "  ";
    const itemIndent = "    ";
    const body = entries
      .map(([k, v]) => `${itemIndent}<key>${xmlEscape(k)}</key>\n${itemIndent}<string>${xmlEscape(v)}</string>`)
      .join("\n");
    const block = `${keyIndent}<key>EnvironmentVariables</key>\n${keyIndent}<dict>\n${body}\n${keyIndent}</dict>\n`;
    const before = xml.slice(0, lastDictClose);
    const sep = before.endsWith("\n") ? "" : "\n";
    updatedXml = `${before}${sep}${block}${xml.slice(lastDictClose)}`;
  }

  const outBytes = Buffer.from(updatedXml, "utf8");
  return {
    bytes: outBytes,
    sha256: sha256(outBytes),
    appliedKeys: entries.map(([key]) => key),
  };
}

export function restoreServiceDefinitionSnapshot({
  definitionPath,
  snapshot,
  rendered = { sha256: "" },
  environmentOverrides = null,
}) {
  let expectedSha256 = snapshot.sha256;
  let appliedEnvironmentKeys = [];
  let finalBytes = null;
  if (snapshot.existed) {
    const sourceBytes = Buffer.from(snapshot.bytes_base64, "base64");
    if (sha256(sourceBytes) !== snapshot.sha256) throw new Error("service definition snapshot integrity mismatch");
    finalBytes = sourceBytes;
    if (environmentOverrides) {
      const patched = applyRollbackEnvironmentOverridesToPlistBytes(sourceBytes, environmentOverrides);
      finalBytes = patched.bytes;
      expectedSha256 = patched.sha256;
      appliedEnvironmentKeys = patched.appliedKeys;
    }
  }
  const alreadyMatchesPatchedRestore =
    snapshot.existed &&
    appliedEnvironmentKeys.length > 0 &&
    existsSync(definitionPath) &&
    lstatSync(definitionPath).isFile() &&
    !lstatSync(definitionPath).isSymbolicLink() &&
    sha256(readFileSync(definitionPath)) === expectedSha256;
  const state = observedState({ definitionPath, snapshot, rendered });
  if (!alreadyMatchesPatchedRestore && !new Set(["target", "source", "absent"]).has(state)) {
    throw new Error("service definition is unexpectedly modified; refusing rollback overwrite");
  }
  if (snapshot.existed) {
    writeAtomic(definitionPath, finalBytes, snapshot.metadata || { mode: 0o644 });
  } else {
    rmSync(definitionPath, { force: true });
  }
  const restored = snapshot.existed
    ? sha256(readFileSync(definitionPath)) === expectedSha256 ? "source" : "unexpected"
    : existsSync(definitionPath) ? "unexpected" : "absent";
  if (!new Set(["source", "absent"]).has(restored)) throw new Error("service definition rollback verification failed");
  return {
    state: restored,
    source_sha256: snapshot.sha256,
    ...(snapshot.existed ? { restored_sha256: expectedSha256 } : {}),
    ...(appliedEnvironmentKeys.length > 0
      ? { compat_environment_applied: true, applied_environment_keys: appliedEnvironmentKeys }
      : {}),
  };
}

function runCli(argv) {
  const [command, ...rest] = argv;
  if (!new Set(["render", "install"]).has(command)) {
    throw new Error("service definition CLI requires render or install");
  }
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index];
    if (!key?.startsWith("--") || !rest[index + 1]) throw new Error("invalid service definition CLI argument");
    options[key.slice(2).replaceAll("-", "_")] = rest[index + 1];
  }
  if (!options.input || !options.output) throw new Error("render requires --input and --output");
  const bundle = JSON.parse(readFileSync(options.input, "utf8"));
  const rendered = renderServiceDefinition(bundle);
  if (command === "install") {
    writeRenderedServiceDefinition({ definitionPath: options.output, rendered });
  } else {
    writeAtomic(options.output, rendered.bytes, { mode: 0o600 });
  }
  process.stdout.write(`${JSON.stringify({ sha256: rendered.sha256 })}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[oysterun-service-definition] ${error.message}\n`);
    process.exitCode = 1;
  }
}
