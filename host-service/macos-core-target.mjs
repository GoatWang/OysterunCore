import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { compareOysterunSemver } from "./npm-update-policy.mjs";

// P879: Shared per-account standalone macOS Host Core layout, target resolution,
// ordered lock hierarchy, transaction journal, and P855 coexistence guards.

export const MACOS_CORE_CATALOG_SCHEMA = "oysterun.macos_core_catalog.v1";
export const MACOS_CORE_HOST_BINDING_SCHEMA = "oysterun.macos_core_host_binding.v1";
export const MACOS_CORE_TX_SCHEMA = "oysterun.macos_core_transaction.v1";
export const MACOS_CORE_MANIFEST_SCHEMA = "oysterun.macos_core_version_manifest.v1";

// macOS struct sockaddr_un.sun_path is 104 bytes including NUL terminator.
export const MACOS_SUN_PATH_MAX_BYTES = 104;

export const LOCK_ORDER = Object.freeze([
  "app",
  "catalog",
  "host",
  "storage",
  "login",
]);

export const TX_STAGES = Object.freeze([
  "prepared",
  "staged",
  "quiesced",
  "selected",
  "verified",
  "committed",
  "rolled_back",
  "recovery_required",
]);

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function canonicalPath(targetPath) {
  if (!isNonEmptyString(targetPath) || !isAbsolute(targetPath) || /[\r\n\t\0]/u.test(targetPath)) {
    throw new Error("macOS Core paths must be exact absolute paths without control characters.");
  }
  const normalized = resolve(targetPath);
  if (existsSync(normalized)) return realpathSync(normalized);
  const parent = dirname(normalized);
  if (parent === normalized) return normalized;
  return join(canonicalPath(parent), basename(normalized));
}

export function isPathInside(parentPath, childPath) {
  const rel = relative(resolve(parentPath), resolve(childPath));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function resolveAccountHomeDir({ homeDir = null, env = process.env, allowRoot = false } = {}) {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid === 0 && !allowRoot && !isNonEmptyString(homeDir) && !isNonEmptyString(env?.OYSTERUN_MACOS_CORE_ROOT)) {
    throw new Error("Pure root execution without a target non-root macOS user account is rejected.");
  }
  if (isNonEmptyString(homeDir)) {
    return canonicalPath(resolve(homeDir.trim()));
  }
  try {
    const info = userInfo();
    if (isNonEmptyString(info?.homedir)) {
      return canonicalPath(info.homedir);
    }
  } catch {
    // Fallback to homedir() if userInfo() fails in sandboxed environments.
  }
  return canonicalPath(homedir());
}

export function resolveMacOsCoreRoot({ homeDir = null, coreRoot = null, env = process.env, allowRoot = false } = {}) {
  if (isNonEmptyString(coreRoot)) {
    return canonicalPath(resolve(coreRoot.trim()));
  }
  if (isNonEmptyString(env?.OYSTERUN_MACOS_CORE_ROOT)) {
    return canonicalPath(resolve(env.OYSTERUN_MACOS_CORE_ROOT.trim()));
  }
  const accountHome = resolveAccountHomeDir({ homeDir, env, allowRoot });
  return join(accountHome, "Library", "Application Support", "Oysterun", "Core");
}

export function resolveDefaultMacConfigDir({ homeDir = null, env = process.env, allowRoot = false } = {}) {
  const accountHome = resolveAccountHomeDir({ homeDir, env, allowRoot });
  return join(accountHome, ".oysterun");
}

export function isDefaultMacHostConfigDir(configDir, { homeDir = null, env = process.env, allowRoot = false } = {}) {
  if (!isNonEmptyString(configDir)) return false;
  return canonicalPath(resolve(configDir)) === canonicalPath(resolveDefaultMacConfigDir({ homeDir, env, allowRoot }));
}

// Mirrors host-service/config.mjs resolveLocalHostIdentity() exact priority so
// server.mjs, CoreLauncher, OysterunHostApp, bin/oysterun.mjs, onboard.mjs, and
// macos-login-preference.mjs ALWAYS resolve the identical Host identity key.
// Reads BOTH config/host.json and config.json so a port-only stub in one file
// never shadows local_host_id in the other.
export function readLocalHostIdFromConfigDir(configDir) {
  if (!isNonEmptyString(configDir)) return null;
  let canonicalConfig;
  try {
    canonicalConfig = canonicalPath(resolve(configDir));
  } catch {
    return null;
  }
  const readJson = (filePath) => {
    if (!existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const hostCfg = readJson(join(canonicalConfig, "config", "host.json")) || {};
  const legacyCfg = readJson(join(canonicalConfig, "config.json")) || {};
  for (const candidate of [hostCfg.local_host_id, legacyCfg.local_host_id]) {
    if (isNonEmptyString(candidate)) return candidate.trim();
  }
  const cloudNew = readJson(join(canonicalConfig, "config", "cloud-identity.json")) || {};
  const cloudLegacy = readJson(join(canonicalConfig, "cloud_identity.json")) || {};
  for (const candidate of [
    cloudNew.host_id,
    cloudNew.device_id,
    cloudLegacy.host_id,
    cloudLegacy.device_id,
    hostCfg.host_id,
    hostCfg.device_id,
    legacyCfg.host_id,
    legacyCfg.device_id,
  ]) {
    if (isNonEmptyString(candidate)) return candidate.trim();
  }
  return null;
}

export function computeOpaqueHostId({ uid = null, configDir, localHostId = null } = {}) {
  const effectiveUid = Number.isInteger(uid)
    ? uid
    : (typeof process.getuid === "function" ? process.getuid() : 0);
  const canonicalConfig = canonicalPath(resolve(configDir));
  const payload = JSON.stringify({
    v: 1,
    uid: effectiveUid,
    config_dir: canonicalConfig,
    local_host_id: isNonEmptyString(localHostId) ? localHostId.trim() : null,
  });
  return createHash("sha256").update(`oysterun-macos-host-id:v1:${payload}`).digest("hex").slice(0, 32);
}

export function computeMacHostServiceLabel({ configDir, localHostId = null, stackName = "production", homeDir = null, env = process.env } = {}) {
  const defaultDir = resolveDefaultMacConfigDir({ homeDir, env, allowRoot: true });
  if (canonicalPath(resolve(configDir)) === canonicalPath(defaultDir) && stackName === "production") {
    return "com.oysterun.host";
  }
  const opaque = computeOpaqueHostId({ configDir, localHostId }).slice(0, 12);
  const safeStack = String(stackName || "custom").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 24) || "custom";
  return `com.oysterun.host.${safeStack}.${opaque}`;
}

export function computeMacLoginTriggerLabel(serviceLabel) {
  if (!isNonEmptyString(serviceLabel)) {
    throw new Error("A valid service label is required to derive the login trigger label.");
  }
  return `${serviceLabel.trim()}.login-trigger`;
}

export function validateUnixSocketPath(socketPath) {
  if (!isNonEmptyString(socketPath) || !isAbsolute(socketPath) || /[\r\n\t\0]/u.test(socketPath)) {
    throw new Error("Unix socket path must be an absolute path without control characters.");
  }
  const byteLengthWithNul = Buffer.byteLength(socketPath, "utf8") + 1;
  if (byteLengthWithNul > MACOS_SUN_PATH_MAX_BYTES) {
    const error = new Error(
      `Unix socket path exceeds macOS sun_path limit (${byteLengthWithNul} > ${MACOS_SUN_PATH_MAX_BYTES} bytes); refusing truncation.`
    );
    error.code = "MACOS_SUN_PATH_TOO_LONG";
    throw error;
  }
  return { path: socketPath, bytesWithNul: byteLengthWithNul };
}

export function resolveHostControlSocketPath({ opaqueHostId, runtimeDir = null, homeDir = null, env = process.env } = {}) {
  if (!isNonEmptyString(opaqueHostId) || !/^[a-f0-9]{16,64}$/i.test(opaqueHostId)) {
    throw new Error("A valid opaqueHostId is required for the Host control socket.");
  }
  const shortId = opaqueHostId.slice(0, 16);
  const baseDir = isNonEmptyString(runtimeDir)
    ? resolve(runtimeDir.trim())
    : join(resolveAccountHomeDir({ homeDir, env, allowRoot: true }), ".oysterun", "sock");
  const candidate = join(baseDir, `h-${shortId}.sock`);
  if (Buffer.byteLength(candidate, "utf8") + 1 <= MACOS_SUN_PATH_MAX_BYTES) {
    return validateUnixSocketPath(candidate).path;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const fallback = join("/tmp", `oy-${uid}`, `h-${shortId}.sock`);
  return validateUnixSocketPath(fallback).path;
}

export function ensurePrivateDir(dirPath) {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dirPath, 0o700);
  } catch {
    // Best-effort on filesystems without POSIX chmod support.
  }
  return dirPath;
}

export function writePrivateJsonAtomic(filePath, data) {
  const dir = dirname(filePath);
  ensurePrivateDir(dir);
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  const content = `${JSON.stringify(data, null, 2)}\n`;
  writeFileSync(tmpPath, content, { mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX chmod.
  }
  renameSync(tmpPath, filePath);
  return filePath;
}

export function getMacCoreLayoutPaths(coreRoot) {
  const root = canonicalPath(resolve(coreRoot));
  return {
    root,
    launcherDir: join(root, "launcher"),
    launcherBin: join(root, "launcher", "oysterun-core-launcher"),
    versionsDir: join(root, "versions"),
    stagingDir: join(root, "staging"),
    transactionsDir: join(root, "transactions"),
    hostsDir: join(root, "hosts"),
    locksDir: join(root, "locks"),
    catalogPath: join(root, "catalog.json"),
  };
}

export function getMacCoreVersionPaths(coreRoot, versionDigest) {
  if (!isNonEmptyString(versionDigest) || !/^[a-f0-9]{12,64}$/i.test(versionDigest)) {
    throw new Error(`Invalid Core version digest: ${String(versionDigest)}`);
  }
  const layout = getMacCoreLayoutPaths(coreRoot);
  const versionDir = join(layout.versionsDir, versionDigest);
  if (!isPathInside(layout.versionsDir, versionDir)) {
    throw new Error("Core version directory escaped versions root.");
  }
  const runtimeDir = join(versionDir, "runtime");
  const appDir = join(versionDir, "app");
  return {
    versionDir,
    runtimeDir,
    nodeBin: join(runtimeDir, "bin", "node"),
    npmCli: join(runtimeDir, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    appDir,
    cliPath: join(appDir, "bin", "oysterun.mjs"),
    serverPath: join(appDir, "host-service", "server.mjs"),
    manifestPath: join(versionDir, "core-manifest.json"),
  };
}

export function isMacCoreRuntimePath(candidatePath, { homeDir = null, coreRoot = null, env = process.env } = {}) {
  if (!isNonEmptyString(candidatePath)) return false;
  const normalized = candidatePath.replaceAll("\\", "/");
  if (/\/Library\/Application Support\/Oysterun\/Core\/versions\/[a-f0-9]{12,64}(?:\/|$)/i.test(normalized)) {
    return true;
  }
  if (isNonEmptyString(coreRoot) || isNonEmptyString(env?.OYSTERUN_MACOS_CORE_ROOT)) {
    try {
      const root = resolveMacOsCoreRoot({ homeDir, coreRoot, env, allowRoot: true });
      const resolvedCandidate = existsSync(candidatePath) ? realpathSync(candidatePath) : resolve(candidatePath);
      return isPathInside(join(root, "versions"), resolvedCandidate);
    } catch {
      return false;
    }
  }
  return false;
}

export function isMacCoreInstallRoot(packageRoot, { homeDir = null, coreRoot = null, env = process.env } = {}) {
  if (!isNonEmptyString(packageRoot)) return false;
  return isMacCoreRuntimePath(packageRoot, { homeDir, coreRoot, env });
}

export function readMacCoreCatalog(coreRoot) {
  const layout = getMacCoreLayoutPaths(coreRoot);
  if (!existsSync(layout.catalogPath)) {
    return {
      schema: MACOS_CORE_CATALOG_SCHEMA,
      generation: 0,
      default_version_digest: null,
      versions: {},
      hosts: {},
      highest_verified_sequence: {},
      updated_at: null,
    };
  }
  const raw = JSON.parse(readFileSync(layout.catalogPath, "utf8"));
  if (!raw || typeof raw !== "object" || raw.schema !== MACOS_CORE_CATALOG_SCHEMA) {
    throw new Error("macOS Core catalog has an unrecognized or corrupt schema.");
  }
  return {
    schema: MACOS_CORE_CATALOG_SCHEMA,
    generation: Number.isInteger(raw.generation) ? raw.generation : 0,
    default_version_digest: isNonEmptyString(raw.default_version_digest) ? raw.default_version_digest : null,
    versions: raw.versions && typeof raw.versions === "object" ? raw.versions : {},
    hosts: raw.hosts && typeof raw.hosts === "object" ? raw.hosts : {},
    highest_verified_sequence:
      raw.highest_verified_sequence && typeof raw.highest_verified_sequence === "object"
        ? raw.highest_verified_sequence
        : {},
    updated_at: raw.updated_at || null,
  };
}

export function writeMacCoreCatalog(coreRoot, catalog) {
  const layout = getMacCoreLayoutPaths(coreRoot);
  ensurePrivateDir(layout.root);
  const next = {
    ...catalog,
    schema: MACOS_CORE_CATALOG_SCHEMA,
    generation: (Number.isInteger(catalog.generation) ? catalog.generation : 0) + 1,
    updated_at: new Date().toISOString(),
  };
  writePrivateJsonAtomic(layout.catalogPath, next);
  return next;
}

// Verify a version directory's files exist, have safe ownership/permissions, and
// contain no symlinks escaping the version directory.
export function verifyMacCoreVersionTree(coreRoot, versionDigest, { uid = null } = {}) {
  const expectedUid = Number.isInteger(uid)
    ? uid
    : (typeof process.getuid === "function" ? process.getuid() : null);
  const paths = getMacCoreVersionPaths(coreRoot, versionDigest);
  if (!existsSync(paths.versionDir)) {
    return { ok: false, code: "version_missing", message: `Core version ${versionDigest} does not exist.` };
  }
  const required = [
    paths.nodeBin,
    paths.cliPath,
    paths.serverPath,
    paths.manifestPath,
  ];
  for (const file of required) {
    if (!existsSync(file)) {
      return { ok: false, code: "version_incomplete", message: `Core version ${versionDigest} is missing ${basename(file)}.` };
    }
    const lst = lstatSync(file);
    if (lst.isSymbolicLink()) {
      const target = realpathSync(file);
      if (!isPathInside(paths.versionDir, target)) {
        return { ok: false, code: "symlink_escape", message: `Symlink ${file} escapes version directory.` };
      }
    }
    const st = statSync(file);
    if (expectedUid !== null && st.uid !== expectedUid) {
      return { ok: false, code: "owner_mismatch", message: `File ${file} is not owned by UID ${expectedUid}.` };
    }
    if ((st.mode & 0o022) !== 0) {
      return { ok: false, code: "unsafe_permissions", message: `File ${file} is group- or world-writable.` };
    }
  }
  // Ensure private runtime NEVER exposes bin/npm, bin/npx, or bin/tmux on PATH.
  for (const forbidden of ["npm", "npx", "tmux"]) {
    const candidate = join(paths.runtimeDir, "bin", forbidden);
    if (existsSync(candidate)) {
      return { ok: false, code: "forbidden_runtime_bin", message: `Private Core runtime must not contain bin/${forbidden}.` };
    }
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(paths.manifestPath, "utf8"));
  } catch {
    return { ok: false, code: "manifest_corrupt", message: "Core version manifest is corrupt." };
  }
  if (!manifest || manifest.schema !== MACOS_CORE_MANIFEST_SCHEMA || manifest.digest !== versionDigest) {
    return { ok: false, code: "manifest_mismatch", message: "Core version manifest digest or schema mismatch." };
  }
  return { ok: true, paths, manifest };
}

// Adopt an existing compatible Core version or seed a new immutable version without
// downgrading a newer compatible version already active for this Host.
export function adoptOrRegisterHostCoreVersion({
  coreRoot,
  configDir,
  localHostId = null,
  channel = "beta",
  serviceLabel = null,
  appBundlePath = null,
  candidateDigest,
  candidateMetadata,
  forceVersionSwitch = false,
  uid = null,
} = {}) {
  const canonicalConfig = canonicalPath(resolve(configDir));
  const opaqueHostId = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId });
  const verification = verifyMacCoreVersionTree(coreRoot, candidateDigest, { uid });
  if (!verification.ok) {
    const error = new Error(verification.message);
    error.code = verification.code;
    throw error;
  }

  const catalog = readMacCoreCatalog(coreRoot);
  const versions = { ...catalog.versions };
  versions[candidateDigest] = {
    digest: candidateDigest,
    version: candidateMetadata?.version || verification.manifest.version,
    channel: candidateMetadata?.channel || verification.manifest.channel || channel,
    arch: candidateMetadata?.arch || verification.manifest.arch || process.arch,
    min_macos: candidateMetadata?.min_macos || verification.manifest.min_macos || "13.0",
    sha256: candidateMetadata?.sha256 || verification.manifest.sha256 || candidateDigest,
    verified_at: new Date().toISOString(),
  };

  // If this Host was previously seeded before config.json got its local_host_id,
  // carry forward its binding metadata and retire the superseded pre-identity key.
  let existingHost = catalog.hosts[opaqueHostId] || null;
  const supersededPreIdentityKeys = [];
  if (isNonEmptyString(localHostId)) {
    for (const [key, entry] of Object.entries(catalog.hosts)) {
      if (
        key !== opaqueHostId &&
        entry &&
        entry.config_dir === canonicalConfig &&
        !isNonEmptyString(entry.local_host_id)
      ) {
        if (!existingHost) existingHost = entry;
        supersededPreIdentityKeys.push(key);
      }
    }
  }
  let chosenDigest = candidateDigest;
  let adoptedExisting = false;

  if (!forceVersionSwitch && existingHost?.active_version_digest) {
    const existingDigest = existingHost.active_version_digest;
    const existingMeta = versions[existingDigest];
    const existingCheck = verifyMacCoreVersionTree(coreRoot, existingDigest, { uid });
    if (existingCheck.ok && existingMeta?.version) {
      const cmp = compareOysterunSemver(existingMeta.version, versions[candidateDigest].version);
      if (cmp !== null && cmp >= 0) {
        chosenDigest = existingDigest;
        adoptedExisting = true;
      }
    }
  } else if (!forceVersionSwitch && !existingHost && catalog.default_version_digest) {
    const defDigest = catalog.default_version_digest;
    const defMeta = versions[defDigest];
    const defCheck = verifyMacCoreVersionTree(coreRoot, defDigest, { uid });
    if (defCheck.ok && defMeta?.version) {
      const cmp = compareOysterunSemver(defMeta.version, versions[candidateDigest].version);
      if (cmp !== null && cmp >= 0) {
        chosenDigest = defDigest;
        adoptedExisting = true;
      }
    }
  }

  const nextHost = {
    schema: MACOS_CORE_HOST_BINDING_SCHEMA,
    opaque_host_id: opaqueHostId,
    config_dir: canonicalConfig,
    local_host_id: isNonEmptyString(localHostId) ? localHostId.trim() : existingHost?.local_host_id || null,
    channel: existingHost?.channel || channel,
    active_version_digest: chosenDigest,
    previous_version_digest:
      chosenDigest !== existingHost?.active_version_digest
        ? (existingHost?.active_version_digest || null)
        : (existingHost?.previous_version_digest || null),
    service_label:
      isNonEmptyString(serviceLabel)
        ? serviceLabel.trim()
        : existingHost?.service_label || computeMacHostServiceLabel({ configDir: canonicalConfig, localHostId }),
    app_bundle_path: isNonEmptyString(appBundlePath) ? appBundlePath.trim() : existingHost?.app_bundle_path || null,
    updated_at: new Date().toISOString(),
  };

  const nextDefaultDigest = (() => {
    if (!catalog.default_version_digest || !versions[catalog.default_version_digest]) {
      return chosenDigest;
    }
    const cmp = compareOysterunSemver(
      versions[chosenDigest]?.version || "0.0.0",
      versions[catalog.default_version_digest]?.version || "0.0.0"
    );
    return cmp !== null && cmp > 0 ? chosenDigest : catalog.default_version_digest;
  })();

  const nextHosts = { ...catalog.hosts };
  for (const staleKey of supersededPreIdentityKeys) {
    delete nextHosts[staleKey];
  }
  nextHosts[opaqueHostId] = nextHost;

  const savedCatalog = writeMacCoreCatalog(coreRoot, {
    ...catalog,
    default_version_digest: nextDefaultDigest,
    versions,
    hosts: nextHosts,
  });

  const hostDir = join(getMacCoreLayoutPaths(coreRoot).hostsDir, opaqueHostId);
  writePrivateJsonAtomic(join(hostDir, "binding.json"), nextHost);

  return {
    opaqueHostId,
    adoptedExisting,
    chosenDigest,
    versionPaths: getMacCoreVersionPaths(coreRoot, chosenDigest),
    hostBinding: nextHost,
    catalog: savedCatalog,
  };
}

// Migrate a pre-identity seed binding (local_host_id === null) in catalog.json
// to the real identity-bound opaque_host_id once config.json establishes local_host_id.
export function migratePreIdentityHostBinding({
  coreRoot,
  configDir,
  localHostId = null,
  uid = null,
} = {}) {
  const canonicalConfig = canonicalPath(resolve(configDir));
  const resolvedLocalHostId = isNonEmptyString(localHostId)
    ? localHostId.trim()
    : readLocalHostIdFromConfigDir(canonicalConfig);
  if (!isNonEmptyString(resolvedLocalHostId)) {
    return { migrated: false, reason: "no_local_host_id" };
  }
  const opaqueHostId = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId: resolvedLocalHostId });
  const catalog = readMacCoreCatalog(coreRoot);
  if (catalog.hosts[opaqueHostId]) {
    return { migrated: false, opaqueHostId, reason: "already_bound" };
  }
  const preIdentityMatches = Object.entries(catalog.hosts).filter(
    ([, entry]) =>
      entry &&
      entry.config_dir === canonicalConfig &&
      !isNonEmptyString(entry.local_host_id)
  );
  if (preIdentityMatches.length !== 1) {
    return { migrated: false, opaqueHostId, reason: "no_unique_pre_identity_binding" };
  }
  const [oldKey, oldBinding] = preIdentityMatches[0];
  const lock = acquireOrderedOperationLocks(coreRoot, [
    { kind: "catalog", key: "account" },
    { kind: "host", key: opaqueHostId },
  ]);
  try {
    const freshCatalog = readMacCoreCatalog(coreRoot);
    if (freshCatalog.hosts[opaqueHostId]) {
      return { migrated: false, opaqueHostId, reason: "already_bound" };
    }
    const currentOld = freshCatalog.hosts[oldKey];
    if (!currentOld || currentOld.config_dir !== canonicalConfig || isNonEmptyString(currentOld.local_host_id)) {
      return { migrated: false, opaqueHostId, reason: "binding_changed" };
    }
    const migratedBinding = {
      ...currentOld,
      opaque_host_id: opaqueHostId,
      local_host_id: resolvedLocalHostId,
      updated_at: new Date().toISOString(),
    };
    const nextHosts = { ...freshCatalog.hosts };
    delete nextHosts[oldKey];
    nextHosts[opaqueHostId] = migratedBinding;
    writeMacCoreCatalog(coreRoot, { ...freshCatalog, hosts: nextHosts });
    const hostDir = join(getMacCoreLayoutPaths(coreRoot).hostsDir, opaqueHostId);
    writePrivateJsonAtomic(join(hostDir, "binding.json"), migratedBinding);
    return { migrated: true, fromOpaqueHostId: oldKey, opaqueHostId, binding: migratedBinding };
  } finally {
    lock.release();
  }
}

// Single-shot immutable target resolution: resolves ONE fixed version directory
// for a Host so nodeBin, cliPath, serverPath, and tool_scripts never mix versions
// across an in-flight update (fixes E02).
export function resolveHostCoreTarget({
  coreRoot,
  configDir,
  localHostId = null,
  uid = null,
} = {}) {
  const canonicalConfig = canonicalPath(resolve(configDir));
  const resolvedLocalHostId = isNonEmptyString(localHostId)
    ? localHostId.trim()
    : readLocalHostIdFromConfigDir(canonicalConfig);
  const opaqueHostId = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId: resolvedLocalHostId });
  const catalog = readMacCoreCatalog(coreRoot);

  // Match exact opaqueHostId first; if localHostId was not yet present when the binding
  // was seeded (e.g. clean Mac before setup created local_host_id), match unique config_dir entry.
  let binding = catalog.hosts[opaqueHostId] || null;
  let matchedPreIdentitySeed = false;
  if (!binding) {
    const matches = Object.values(catalog.hosts).filter(
      (entry) => entry && entry.config_dir === canonicalConfig
    );
    if (matches.length === 1) {
      binding = matches[0];
      if (isNonEmptyString(resolvedLocalHostId) && !isNonEmptyString(binding.local_host_id)) {
        matchedPreIdentitySeed = true;
      }
    } else if (matches.length > 1) {
      const error = new Error("Ambiguous macOS Core host bindings for the same config directory.");
      error.code = "AMBIGUOUS_HOST_BINDING";
      throw error;
    }
  }

  const chosenDigest = binding?.active_version_digest || catalog.default_version_digest;
  if (!chosenDigest) {
    return {
      resolved: false,
      code: "core_not_installed",
      opaqueHostId,
      configDir: canonicalConfig,
      binding,
      catalogGeneration: catalog.generation,
    };
  }
  const verification = verifyMacCoreVersionTree(coreRoot, chosenDigest, { uid });
  if (!verification.ok) {
    return {
      resolved: false,
      code: verification.code,
      message: verification.message,
      opaqueHostId,
      configDir: canonicalConfig,
      digest: chosenDigest,
      binding,
      catalogGeneration: catalog.generation,
    };
  }
  return {
    resolved: true,
    opaqueHostId: matchedPreIdentitySeed ? opaqueHostId : (binding?.opaque_host_id || opaqueHostId),
    migratedFromOpaqueHostId: matchedPreIdentitySeed ? binding?.opaque_host_id || null : null,
    configDir: canonicalConfig,
    digest: chosenDigest,
    version: catalog.versions[chosenDigest]?.version || verification.manifest.version,
    channel: binding?.channel || catalog.versions[chosenDigest]?.channel || "beta",
    previousDigest: binding?.previous_version_digest || null,
    paths: verification.paths,
    manifest: verification.manifest,
    binding,
    catalogGeneration: catalog.generation,
  };
}

// Non-blocking atomic lock file (O_CREAT | O_EXCL) with ordered acquisition (§02.1).
// Never steals a lock based on elapsed time; verifies owner metadata cleanly.
export function acquireOrderedOperationLocks(coreRoot, lockSpecs = []) {
  const layout = getMacCoreLayoutPaths(coreRoot);
  ensurePrivateDir(layout.locksDir);

  const normalized = lockSpecs.map((spec) => {
    const rank = LOCK_ORDER.indexOf(spec.kind);
    if (rank < 0) throw new Error(`Unknown lock kind: ${spec.kind}`);
    const safeKey = String(spec.key || "global").replace(/[^a-zA-Z0-9._-]+/g, "_");
    return {
      rank,
      kind: spec.kind,
      key: safeKey,
      path: join(layout.locksDir, `${String(rank).padStart(2, "0")}-${spec.kind}-${safeKey}.lock`),
    };
  });

  // Sort strictly by canonical hierarchy rank then key to prevent deadlocks.
  normalized.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.key.localeCompare(b.key)));

  const acquired = [];
  try {
    for (const item of normalized) {
      if (acquired.some((held) => held.path === item.path)) continue;
      let fd;
      try {
        fd = openSync(item.path, "wx", 0o600);
      } catch (err) {
        if (err?.code === "EEXIST") {
          let holder = null;
          try {
            holder = JSON.parse(readFileSync(item.path, "utf8"));
          } catch {
            holder = null;
          }
          const busy = new Error(`Operation lock busy: ${item.kind}:${item.key}`);
          busy.code = "OYSTERUN_LOCK_BUSY";
          busy.lockKind = item.kind;
          busy.lockKey = item.key;
          busy.holder = holder;
          throw busy;
        }
        throw err;
      }
      try {
        writeFileSync(
          fd,
          JSON.stringify({
            pid: process.pid,
            kind: item.kind,
            key: item.key,
            acquired_at: new Date().toISOString(),
          }) + "\n"
        );
      } finally {
        closeSync(fd);
      }
      acquired.push(item);
    }
  } catch (err) {
    for (let i = acquired.length - 1; i >= 0; i -= 1) {
      try {
        unlinkSync(acquired[i].path);
      } catch {
        // Best-effort rollback of already acquired locks.
      }
    }
    throw err;
  }

  let released = false;
  return {
    locks: acquired.map((item) => ({ kind: item.kind, key: item.key, path: item.path })),
    release() {
      if (released) return;
      released = true;
      for (let i = acquired.length - 1; i >= 0; i -= 1) {
        try {
          unlinkSync(acquired[i].path);
        } catch {
          // Ignore if already removed.
        }
      }
    },
  };
}

// Transaction journal helpers (§02.3)
export function writeMacCoreTransaction(coreRoot, opId, record) {
  if (!isNonEmptyString(opId) || !/^[a-zA-Z0-9._-]+$/.test(opId)) {
    throw new Error(`Invalid operation ID: ${String(opId)}`);
  }
  if (!TX_STAGES.includes(record?.stage)) {
    throw new Error(`Invalid transaction stage: ${String(record?.stage)}`);
  }
  const layout = getMacCoreLayoutPaths(coreRoot);
  const txDir = join(layout.transactionsDir, opId);
  const txPath = join(txDir, "transaction.json");
  const next = {
    ...record,
    schema: MACOS_CORE_TX_SCHEMA,
    operation_id: opId,
    updated_at: new Date().toISOString(),
  };
  writePrivateJsonAtomic(txPath, next);
  return next;
}

export function listActiveMacCoreTransactions(coreRoot) {
  const layout = getMacCoreLayoutPaths(coreRoot);
  if (!existsSync(layout.transactionsDir)) return [];
  const active = [];
  for (const entry of readdirSync(layout.transactionsDir)) {
    const txPath = join(layout.transactionsDir, entry, "transaction.json");
    if (!existsSync(txPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(txPath, "utf8"));
      if (
        parsed?.schema === MACOS_CORE_TX_SCHEMA &&
        !["committed", "rolled_back"].includes(parsed.stage)
      ) {
        active.push(parsed);
      }
    } catch {
      active.push({ operation_id: entry, stage: "recovery_required", corrupt: true });
    }
  }
  return active;
}

// P855 mutual exclusion & shared version retention (§09.2):
// Ensures removing one Host or entry NEVER deletes a Core version referenced by
// another Host, an active transaction, or rollback protection.
export function inspectMacCoreUninstallCoexistence({
  coreRoot,
  configDir,
  localHostId = null,
  uid = null,
  expectedCatalogGeneration = null,
} = {}) {
  const canonicalConfig = canonicalPath(resolve(configDir));
  const resolvedLocalHostId = isNonEmptyString(localHostId)
    ? localHostId.trim()
    : readLocalHostIdFromConfigDir(canonicalConfig);
  const opaqueHostId = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId: resolvedLocalHostId });
  const catalog = readMacCoreCatalog(coreRoot);
  const activeTransactions = listActiveMacCoreTransactions(coreRoot);

  if (expectedCatalogGeneration !== null && catalog.generation !== expectedCatalogGeneration) {
    return {
      allowed: false,
      code: "catalog_changed_since_inventory",
      reason: "Core catalog changed after uninstall inventory; re-run preflight.",
      catalogGeneration: catalog.generation,
      activeTransactions,
    };
  }
  if (activeTransactions.length > 0) {
    return {
      allowed: false,
      code: "active_core_transaction",
      reason: `Cannot uninstall while Core transaction(s) are active or require recovery: ${activeTransactions.map((t) => `${t.operation_id}(${t.stage})`).join(", ")}.`,
      catalogGeneration: catalog.generation,
      activeTransactions,
    };
  }

  const otherHosts = Object.values(catalog.hosts).filter(
    (entry) => entry && entry.opaque_host_id !== opaqueHostId && entry.config_dir !== canonicalConfig
  );
  const retainedDigests = new Set();
  for (const other of otherHosts) {
    if (other.active_version_digest) retainedDigests.add(other.active_version_digest);
    if (other.previous_version_digest) retainedDigests.add(other.previous_version_digest);
  }

  const allDigests = Object.keys(catalog.versions);
  const removableDigests = allDigests.filter((d) => !retainedDigests.has(d));
  return {
    allowed: true,
    opaqueHostId,
    catalogGeneration: catalog.generation,
    otherHostCount: otherHosts.length,
    retainedDigests: [...retainedDigests],
    removableDigests,
    sharedCoreRetained: otherHosts.length > 0,
  };
}

export function pruneUnreferencedCoreVersions(coreRoot, { keepDigests = [] } = {}) {
  const activeTx = listActiveMacCoreTransactions(coreRoot);
  if (activeTx.length > 0) {
    return { removed: [], skippedReason: "active_core_transaction" };
  }
  const catalog = readMacCoreCatalog(coreRoot);
  const referenced = new Set(keepDigests.filter(isNonEmptyString));
  if (catalog.default_version_digest) referenced.add(catalog.default_version_digest);
  for (const host of Object.values(catalog.hosts)) {
    if (host?.active_version_digest) referenced.add(host.active_version_digest);
    if (host?.previous_version_digest) referenced.add(host.previous_version_digest);
  }
  const layout = getMacCoreLayoutPaths(coreRoot);
  const removed = [];
  if (existsSync(layout.versionsDir)) {
    for (const digest of readdirSync(layout.versionsDir)) {
      if (referenced.has(digest)) continue;
      const versionDir = join(layout.versionsDir, digest);
      if (isPathInside(layout.versionsDir, versionDir)) {
        rmSync(versionDir, { recursive: true, force: true });
        delete catalog.versions[digest];
        removed.push(digest);
      }
    }
  }
  if (removed.length > 0) {
    writeMacCoreCatalog(coreRoot, catalog);
  }
  return { removed, skippedReason: null };
}

// Compute a deterministic 32-hex digest for a bundled/staged Core runtime tree.
export function computeSeedCoreDigest({ sourceRuntimeDir, version = null } = {}) {
  const seedManifestPath = join(sourceRuntimeDir, "core-seed-manifest.json");
  if (existsSync(seedManifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(seedManifestPath, "utf8"));
      if (isNonEmptyString(parsed?.digest) && /^[a-f0-9]{12,64}$/i.test(parsed.digest.trim())) {
        return parsed.digest.trim().toLowerCase();
      }
    } catch {
      // Fall through to deterministic content hash.
    }
  }
  const appPkgPath = join(sourceRuntimeDir, "app", "package.json");
  const nodeBinPath = join(sourceRuntimeDir, "bin", "node");
  const serverPath = join(sourceRuntimeDir, "app", "host-service", "server.mjs");
  const hash = createHash("sha256");
  hash.update(`oysterun-macos-core-seed:v1:${version || ""}:`);
  for (const candidate of [appPkgPath, serverPath, nodeBinPath]) {
    if (existsSync(candidate)) {
      const st = statSync(candidate);
      hash.update(`${basename(candidate)}:${st.size}:`);
      hash.update(readFileSync(candidate));
    }
  }
  return hash.digest("hex").slice(0, 32);
}

// Atomically provision ~/Library/Application Support/Oysterun/Core/ (0700/0600)
// from a verified bundled/staged runtime + launcher, adopting any newer compatible
// Core version already active for this Host without downgrading (§01-03, Q8, Q9-6/8).
export function provisionStandaloneMacCore({
  coreRoot,
  sourceRuntimeDir,
  sourceLauncherBin = null,
  configDir,
  localHostId = null,
  channel = null,
  appBundlePath = null,
  serviceLabel = null,
  uid = null,
} = {}) {
  const layout = getMacCoreLayoutPaths(coreRoot);
  const canonicalConfig = canonicalPath(resolve(configDir));
  const resolvedLocalHostId = isNonEmptyString(localHostId)
    ? localHostId.trim()
    : readLocalHostIdFromConfigDir(canonicalConfig);
  const opaqueHostId = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId: resolvedLocalHostId });

  if (!isNonEmptyString(sourceRuntimeDir) || !existsSync(sourceRuntimeDir)) {
    throw Object.assign(new Error("Source runtime directory is missing for standalone Core provisioning."), {
      code: "source_runtime_missing",
    });
  }
  const sourceNodeBin = join(sourceRuntimeDir, "bin", "node");
  const sourceAppDir = join(sourceRuntimeDir, "app");
  const sourcePkgPath = join(sourceAppDir, "package.json");
  const sourceCliPath = join(sourceAppDir, "bin", "oysterun.mjs");
  const sourceServerPath = join(sourceAppDir, "host-service", "server.mjs");
  for (const requiredPath of [sourceNodeBin, sourcePkgPath, sourceCliPath, sourceServerPath]) {
    if (!existsSync(requiredPath)) {
      throw Object.assign(
        new Error(`Source runtime is incomplete: missing ${basename(requiredPath)}.`),
        { code: "source_runtime_incomplete" }
      );
    }
  }

  const pkg = JSON.parse(readFileSync(sourcePkgPath, "utf8"));
  const seedVersion = isNonEmptyString(pkg?.version) ? pkg.version.trim() : "0.0.0";
  const resolvedChannel = isNonEmptyString(channel)
    ? channel.trim()
    : seedVersion.includes("-")
      ? "beta"
      : "stable";
  const seedDigest = computeSeedCoreDigest({ sourceRuntimeDir, version: seedVersion });

  ensurePrivateDir(layout.root);
  ensurePrivateDir(layout.launcherDir);
  ensurePrivateDir(layout.versionsDir);
  ensurePrivateDir(layout.stagingDir);
  ensurePrivateDir(layout.transactionsDir);
  ensurePrivateDir(layout.hostsDir);

  const lock = acquireOrderedOperationLocks(layout.root, [
    { kind: "catalog", key: "account" },
    { kind: "host", key: opaqueHostId },
  ]);

  let stagingDir = null;
  try {
    // 1. Atomically provision the native CoreLauncher binary if supplied.
    if (isNonEmptyString(sourceLauncherBin)) {
      if (!existsSync(sourceLauncherBin)) {
        throw Object.assign(new Error("Bundled CoreLauncher binary is missing."), {
          code: "source_launcher_missing",
        });
      }
      const needsLauncherCopy = (() => {
        if (!existsSync(layout.launcherBin)) return true;
        try {
          const srcHash = createHash("sha256").update(readFileSync(sourceLauncherBin)).digest("hex");
          const dstHash = createHash("sha256").update(readFileSync(layout.launcherBin)).digest("hex");
          return srcHash !== dstHash;
        } catch {
          return true;
        }
      })();
      if (needsLauncherCopy) {
        const tmpLauncher = join(layout.launcherDir, `.oysterun-core-launcher.tmp.${process.pid}.${randomBytes(4).toString("hex")}`);
        copyFileSync(sourceLauncherBin, tmpLauncher);
        chmodSync(tmpLauncher, 0o700);
        renameSync(tmpLauncher, layout.launcherBin);
      } else {
        chmodSync(layout.launcherBin, 0o700);
      }
    }

    // 2. Stage & verify versions/<digest>/ atomically if not already verified on disk.
    const destPaths = getMacCoreVersionPaths(layout.root, seedDigest);
    const existingVerify = existsSync(destPaths.versionDir)
      ? verifyMacCoreVersionTree(layout.root, seedDigest, { uid })
      : { ok: false };

    let newlySeededVersion = false;
    if (!existingVerify.ok) {
      stagingDir = join(layout.stagingDir, `seed-${process.pid}-${randomBytes(4).toString("hex")}`);
      ensurePrivateDir(stagingDir);
      const stagedRuntimeDir = join(stagingDir, "runtime");
      const stagedAppDir = join(stagingDir, "app");
      ensurePrivateDir(join(stagedRuntimeDir, "bin"));
      copyFileSync(sourceNodeBin, join(stagedRuntimeDir, "bin", "node"));
      chmodSync(join(stagedRuntimeDir, "bin", "node"), 0o700);

      const sourceNpmDir = join(sourceRuntimeDir, "lib", "node_modules", "npm");
      if (existsSync(sourceNpmDir)) {
        mkdirSync(join(stagedRuntimeDir, "lib", "node_modules"), { recursive: true, mode: 0o700 });
        cpSync(sourceNpmDir, join(stagedRuntimeDir, "lib", "node_modules", "npm"), {
          recursive: true,
          dereference: false,
        });
      }

      cpSync(sourceAppDir, stagedAppDir, { recursive: true, dereference: false });

      // Remove any forbidden PATH-exposable shims inside private runtime/bin/.
      for (const forbidden of ["npm", "npx", "tmux"]) {
        const p = join(stagedRuntimeDir, "bin", forbidden);
        if (existsSync(p)) rmSync(p, { force: true });
      }

      const manifest = {
        schema: MACOS_CORE_MANIFEST_SCHEMA,
        digest: seedDigest,
        version: seedVersion,
        channel: resolvedChannel,
        arch: process.arch,
        min_macos: "13.0",
        sha256: seedDigest,
        seeded_at: new Date().toISOString(),
      };
      writePrivateJsonAtomic(join(stagingDir, "core-manifest.json"), manifest);

      if (existsSync(destPaths.versionDir)) {
        rmSync(destPaths.versionDir, { recursive: true, force: true });
      }
      renameSync(stagingDir, destPaths.versionDir);
      stagingDir = null;

      const postVerify = verifyMacCoreVersionTree(layout.root, seedDigest, { uid });
      if (!postVerify.ok) {
        rmSync(destPaths.versionDir, { recursive: true, force: true });
        throw Object.assign(new Error(postVerify.message), { code: postVerify.code });
      }
      newlySeededVersion = true;
    }

    // 3. Adopt existing newer compatible Core or bind this Host to the seeded version.
    const registered = adoptOrRegisterHostCoreVersion({
      coreRoot: layout.root,
      configDir: canonicalConfig,
      localHostId: resolvedLocalHostId,
      channel: resolvedChannel,
      serviceLabel,
      appBundlePath,
      candidateDigest: seedDigest,
      candidateMetadata: {
        version: seedVersion,
        channel: resolvedChannel,
        arch: process.arch,
        min_macos: "13.0",
        sha256: seedDigest,
      },
      forceVersionSwitch: false,
      uid,
    });

    return {
      ok: true,
      provisioned: newlySeededVersion,
      adoptedExisting: registered.adoptedExisting,
      coreRoot: layout.root,
      launcherBin: existsSync(layout.launcherBin) ? layout.launcherBin : null,
      opaqueHostId: registered.opaqueHostId,
      digest: registered.chosenDigest,
      version: registered.catalog.versions[registered.chosenDigest]?.version || seedVersion,
      channel: registered.hostBinding.channel,
      versionPaths: registered.versionPaths,
      catalogGeneration: registered.catalog.generation,
    };
  } finally {
    if (stagingDir && isPathInside(layout.stagingDir, stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true });
    }
    lock.release();
  }
}
