// P881: Trusted private bundled tmux resolution, structured error classification,
// versioned retention across package replacement/update/failed-rollback, and
// scoped garbage collection of unreferenced private runtime copies.
//
// Invariants:
// - Never falls back to bare "tmux" or user PATH.
// - Never mutates user PATH, ~/.npmrc, npm prefix, or user ~/.tmux.conf.
// - Distinguishes missing-binary / permission / wrong-arch / missing-lib /
//   protocol-mismatch / integrity failures from confirmed server_gone.
// - Materializes verified versioned private runtimes under <sharedSocketRoot>/private-tmux/
//   (mode 0700) so replacing Oysterun Host.app or npm packages never breaks live
//   terminals, and prunes only unreferenced, non-running copies on scoped cleanup.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PRIVATE_TMUX_ASSETS_REL = join("host-service", "assets", "private-tmux");
export const PRIVATE_TMUX_MANIFEST_FILENAME = "manifest.json";
export const PRIVATE_TMUX_CACHE_DIRNAME = "private-tmux";
export const PRIVATE_TMUX_ROLLBACK_COMPAT_DIRNAME = "rollback-compat";
export const PRIVATE_TMUX_RUNTIME_METADATA_FILENAME = "runtime.json";
export const PRIVATE_TMUX_ORIGIN = Object.freeze({
  PRIVATE_BUNDLED: "private_bundled",
  LEGACY_EXTERNAL: "legacy_external",
  EXPLICIT_OVERRIDE: "explicit_override",
});

const DEFAULT_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SAFE_SEGMENT_RE = /^[a-z0-9._-]+$/i;
const sha256Memo = new Map();

function ensureDir0700(dirPath) {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    const mode = statSync(dirPath).mode & 0o777;
    if ((mode & 0o077) !== 0) chmodSync(dirPath, 0o700);
  } catch {
    // Ignore chmod failure on read-only test roots.
  }
}

function isContainedInside(parentDir, candidatePath) {
  const rel = relative(parentDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function sha256File(filePath) {
  const st = statSync(filePath);
  const cacheKey = `${filePath}:${st.mtimeMs}:${st.size}`;
  const cached = sha256Memo.get(cacheKey);
  if (cached) return cached;
  const digest = createHash("sha256").update(readFileSync(filePath)).digest("hex");
  if (sha256Memo.size > 64) sha256Memo.clear();
  sha256Memo.set(cacheKey, digest);
  return digest;
}

export function buildPrivateTmuxError(kind, message, { code = null, details = null, cause = null } = {}) {
  const error = new Error(message);
  error.code = code || `TMUX_${String(kind || "error").toUpperCase()}`;
  error.tmuxErrorKind = kind;
  if (details) error.details = details;
  if (cause) error.cause = cause;
  return error;
}

// Strictly separate executable/loader/architecture/protocol failures from
// confirmed server/session absence so live terminals are never misclassified
// as exited or silently deleted.
export function classifyTmuxError(error) {
  if (!error) return { kind: "none", detail: "" };
  if (typeof error.tmuxErrorKind === "string" && error.tmuxErrorKind) {
    return { kind: error.tmuxErrorKind, detail: String(error.message || "") };
  }
  const code = String(error.code || "");
  const combined = [error.stderr, error.stdout, error.message]
    .filter((value) => typeof value === "string" && value.trim())
    .join("\n");

  const protoMatch = /protocol version mismatch(?:\s*\(client\s+(\d+),\s*server\s+(\d+)\))?/i.exec(combined);
  if (protoMatch) {
    return {
      kind: "protocol_mismatch",
      clientVersion: protoMatch[1] ? Number(protoMatch[1]) : null,
      serverVersion: protoMatch[2] ? Number(protoMatch[2]) : null,
      detail: combined.trim(),
    };
  }

  if (
    code === "ENOEXEC" ||
    code === "EBADARCH" ||
    /Bad CPU type in executable|Exec format error|cannot execute binary file/i.test(combined)
  ) {
    return { kind: "wrong_architecture", detail: combined.trim() };
  }

  if (
    /Library not loaded|cannot open shared object file|error while loading shared libraries|dyld\[|Symbol not found|image not found|not a dynamic executable/i.test(
      combined
    )
  ) {
    return { kind: "missing_library", detail: combined.trim() };
  }

  if (code === "ENOENT") {
    return { kind: "missing_binary", detail: combined.trim() };
  }

  if (
    code === "EACCES" ||
    code === "EPERM" ||
    /\b(?:Permission denied|Operation not permitted)\b/i.test(combined)
  ) {
    return { kind: "permission_denied", detail: combined.trim() };
  }

  if (
    code === "TMUX_PRIVATE_INTEGRITY_FAILED" ||
    code === "TMUX_PRIVATE_MANIFEST_INVALID" ||
    code === "TMUX_PRIVATE_UNSUPPORTED_PLATFORM" ||
    code === "TMUX_PRIVATE_PATH_ESCAPE"
  ) {
    return { kind: "integrity_failed", detail: combined.trim() };
  }

  // Strictly match ONLY positive server/session-absent diagnostics — NEVER generic
  // "error connecting to" (which also covers Permission denied, transient socket/IPC errors, etc.).
  if (
    /\bno server running\b/i.test(combined) ||
    /error connecting to\s+.+?\s+\(No such file or directory\)/i.test(combined) ||
    /error connecting to\s+.+?\s+\(Connection refused\)/i.test(combined) ||
    /\b(?:can't find session|session not found|can't find pane|no sessions)\b/i.test(combined)
  ) {
    return { kind: "server_gone", detail: combined.trim() };
  }

  return { kind: "command_failed", detail: combined.trim() };
}

export function isTmuxControlFailure(error) {
  const { kind } = classifyTmuxError(error);
  return [
    "missing_binary",
    "permission_denied",
    "wrong_architecture",
    "missing_library",
    "protocol_mismatch",
    "integrity_failed",
  ].includes(kind);
}

export function isTmuxServerConfirmedGone(error) {
  return classifyTmuxError(error).kind === "server_gone";
}

export function privateTmuxTargetKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`;
}

export function readPrivateTmuxManifest(packageRoot = DEFAULT_PACKAGE_ROOT) {
  const resolvedRoot = resolve(packageRoot);
  const assetsRoot = join(resolvedRoot, PRIVATE_TMUX_ASSETS_REL);
  const manifestPath = join(assetsRoot, PRIVATE_TMUX_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    throw buildPrivateTmuxError(
      "missing_binary",
      `Bundled private tmux manifest is missing: ${manifestPath}`,
      { code: "TMUX_PRIVATE_MANIFEST_MISSING" }
    );
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (cause) {
    throw buildPrivateTmuxError(
      "integrity_failed",
      `Bundled private tmux manifest is unreadable: ${manifestPath}`,
      { code: "TMUX_PRIVATE_MANIFEST_INVALID", cause }
    );
  }
  if (!manifest || manifest.schema_version !== 1 || typeof manifest.targets !== "object" || !manifest.tmux_version) {
    throw buildPrivateTmuxError(
      "integrity_failed",
      `Bundled private tmux manifest has invalid schema: ${manifestPath}`,
      { code: "TMUX_PRIVATE_MANIFEST_INVALID" }
    );
  }
  return { manifest, assetsRoot, manifestPath, packageRoot: resolvedRoot };
}

export function resolveBundledPrivateTmux({
  packageRoot = DEFAULT_PACKAGE_ROOT,
  platform = process.platform,
  arch = process.arch,
  verifySha256 = true,
} = {}) {
  const { manifest, assetsRoot, packageRoot: resolvedRoot } = readPrivateTmuxManifest(packageRoot);
  const canonicalAssetsRoot = realpathSync(assetsRoot);
  const targetKey = privateTmuxTargetKey(platform, arch);
  const target = manifest.targets?.[targetKey];
  if (!target || typeof target.relative_path !== "string" || typeof target.sha256 !== "string") {
    throw buildPrivateTmuxError(
      "integrity_failed",
      `Bundled private tmux does not support platform/architecture ${targetKey}.`,
      { code: "TMUX_PRIVATE_UNSUPPORTED_PLATFORM", details: { targetKey } }
    );
  }

  const candidateBinary = resolve(canonicalAssetsRoot, target.relative_path);
  if (!existsSync(candidateBinary)) {
    throw buildPrivateTmuxError(
      "missing_binary",
      `Bundled private tmux binary is missing for ${targetKey}: ${candidateBinary}`,
      { code: "TMUX_PRIVATE_BINARY_MISSING", details: { targetKey, binaryPath: candidateBinary } }
    );
  }
  const canonicalBinary = realpathSync(candidateBinary);
  if (!isContainedInside(canonicalAssetsRoot, canonicalBinary)) {
    throw buildPrivateTmuxError(
      "integrity_failed",
      `Bundled private tmux binary resolves outside the trusted assets root: ${canonicalBinary}`,
      { code: "TMUX_PRIVATE_PATH_ESCAPE", details: { targetKey } }
    );
  }
  const st = statSync(canonicalBinary);
  if (!st.isFile() || (st.mode & 0o111) === 0) {
    throw buildPrivateTmuxError(
      "permission_denied",
      `Bundled private tmux binary is not executable: ${canonicalBinary}`,
      { code: "TMUX_PRIVATE_BINARY_NOT_EXECUTABLE", details: { targetKey, binaryPath: canonicalBinary } }
    );
  }
  if (verifySha256) {
    const actualSha256 = sha256File(canonicalBinary);
    if (actualSha256 !== target.sha256) {
      throw buildPrivateTmuxError(
        "integrity_failed",
        `Bundled private tmux SHA-256 mismatch for ${targetKey}: expected ${target.sha256}, got ${actualSha256}`,
        { code: "TMUX_PRIVATE_INTEGRITY_FAILED", details: { targetKey, expected: target.sha256, actual: actualSha256 } }
      );
    }
  }

  let terminfoDir = null;
  if (typeof manifest.terminfo_dir === "string" && manifest.terminfo_dir) {
    const candidateTerminfo = resolve(canonicalAssetsRoot, manifest.terminfo_dir);
    if (existsSync(candidateTerminfo)) {
      const canonicalTerminfo = realpathSync(candidateTerminfo);
      if (!isContainedInside(canonicalAssetsRoot, canonicalTerminfo)) {
        throw buildPrivateTmuxError(
          "integrity_failed",
          `Bundled private tmux terminfo resolves outside the trusted assets root`,
          { code: "TMUX_PRIVATE_PATH_ESCAPE" }
        );
      }
      terminfoDir = canonicalTerminfo;
    }
  }

  const protocolVersion = Number.isInteger(manifest.protocol_version) ? manifest.protocol_version : 8;
  const runtimeKey = `${manifest.tmux_version}-p${protocolVersion}-${target.sha256.slice(0, 12)}`;

  return {
    origin: PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED,
    runtimeKey,
    version: manifest.tmux_version,
    protocolVersion,
    platform,
    arch,
    targetKey,
    binaryPath: canonicalBinary,
    terminfoDir,
    sha256: target.sha256,
    bytes: target.bytes ?? st.size,
    packageRoot: realpathSync(resolvedRoot),
  };
}

export function buildPrivateTmuxEnv({ baseEnv = process.env, terminfoDir = null } = {}) {
  const env = { ...baseEnv };
  if (terminfoDir) {
    const existing = typeof env.TERMINFO_DIRS === "string" && env.TERMINFO_DIRS.trim()
      ? env.TERMINFO_DIRS.trim()
      : "/etc/terminfo:/lib/terminfo:/usr/share/terminfo";
    const parts = existing.split(":").filter(Boolean);
    if (!parts.includes(terminfoDir)) {
      env.TERMINFO_DIRS = [terminfoDir, ...parts].join(":");
    }
  }
  return env;
}

export function privateTmuxCacheRoot(sharedSocketRoot) {
  return join(resolve(sharedSocketRoot), PRIVATE_TMUX_CACHE_DIRNAME);
}

// Materialize the verified bundled private tmux into ~/.otx/private-tmux/<target>/<key>/
// so package replacement, App replacement, update, or failed rollback never removes
// or locks the executable/terminfo needed by live Terminal servers.
export function ensureRetainedPrivateTmux({ bundled, sharedSocketRoot }) {
  if (!bundled || !bundled.binaryPath || !bundled.runtimeKey || !bundled.targetKey) {
    throw buildPrivateTmuxError("integrity_failed", "Cannot retain an incomplete private tmux descriptor.");
  }
  if (!SAFE_SEGMENT_RE.test(bundled.targetKey) || !SAFE_SEGMENT_RE.test(bundled.runtimeKey)) {
    throw buildPrivateTmuxError("integrity_failed", "Invalid private tmux runtime key.");
  }

  const rootDir = resolve(sharedSocketRoot);
  const cacheRoot = privateTmuxCacheRoot(rootDir);
  const targetDir = join(cacheRoot, bundled.targetKey);
  const runtimeDir = join(targetDir, bundled.runtimeKey);
  const binDir = join(runtimeDir, "bin");
  const retainedBinary = join(binDir, "tmux");
  const retainedTerminfo = join(runtimeDir, "terminfo");
  const metadataPath = join(runtimeDir, PRIVATE_TMUX_RUNTIME_METADATA_FILENAME);

  ensureDir0700(rootDir);
  ensureDir0700(cacheRoot);
  ensureDir0700(targetDir);
  ensureDir0700(runtimeDir);
  ensureDir0700(binDir);

  let binaryReady = false;
  if (existsSync(retainedBinary)) {
    try {
      const st = statSync(retainedBinary);
      if (st.isFile() && (st.mode & 0o111) !== 0 && sha256File(retainedBinary) === bundled.sha256) {
        binaryReady = true;
      }
    } catch {
      binaryReady = false;
    }
  }
  if (!binaryReady) {
    const tmpBin = `${retainedBinary}.${process.pid}.${Date.now()}.tmp`;
    cpSync(bundled.binaryPath, tmpBin, { force: true });
    chmodSync(tmpBin, 0o755);
    renameSync(tmpBin, retainedBinary);
  }

  let effectiveTerminfoDir = bundled.terminfoDir || null;
  if (bundled.terminfoDir && existsSync(bundled.terminfoDir)) {
    if (!existsSync(retainedTerminfo)) {
      const tmpTi = `${retainedTerminfo}.${process.pid}.${Date.now()}.tmp`;
      cpSync(bundled.terminfoDir, tmpTi, { recursive: true, force: true });
      try {
        renameSync(tmpTi, retainedTerminfo);
      } catch (err) {
        rmSync(tmpTi, { recursive: true, force: true });
        if (!existsSync(retainedTerminfo)) throw err;
      }
    }
    effectiveTerminfoDir = retainedTerminfo;
  }

  const metadata = {
    schema_version: 1,
    origin: PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED,
    runtime_key: bundled.runtimeKey,
    target_key: bundled.targetKey,
    tmux_version: bundled.version,
    protocol_version: bundled.protocolVersion,
    sha256: bundled.sha256,
    bytes: bundled.bytes,
    source_package_root: bundled.packageRoot || null,
    updated_at: new Date().toISOString(),
  };
  const tmpMeta = `${metadataPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpMeta, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmpMeta, metadataPath);

  return {
    ...bundled,
    retainedDir: runtimeDir,
    bundledBinaryPath: bundled.binaryPath,
    binaryPath: retainedBinary,
    terminfoDir: effectiveTerminfoDir,
  };
}

export function resolveRetainedPrivateTmux({
  sharedSocketRoot,
  targetKey = privateTmuxTargetKey(),
  runtimeKey,
  verifySha256 = true,
} = {}) {
  if (!sharedSocketRoot || !runtimeKey || !targetKey) return null;
  if (!SAFE_SEGMENT_RE.test(targetKey) || !SAFE_SEGMENT_RE.test(runtimeKey)) {
    throw buildPrivateTmuxError("integrity_failed", `Invalid retained private tmux key: ${runtimeKey}`, {
      code: "TMUX_PRIVATE_PATH_ESCAPE",
    });
  }
  const cacheRoot = privateTmuxCacheRoot(sharedSocketRoot);
  if (!existsSync(cacheRoot)) return null;
  const canonicalCacheRoot = realpathSync(cacheRoot);
  const runtimeDir = join(canonicalCacheRoot, targetKey, runtimeKey);
  if (!existsSync(runtimeDir)) return null;
  const canonicalRuntimeDir = realpathSync(runtimeDir);
  if (!isContainedInside(canonicalCacheRoot, canonicalRuntimeDir)) {
    throw buildPrivateTmuxError("integrity_failed", "Retained private tmux resolves outside cache root", {
      code: "TMUX_PRIVATE_PATH_ESCAPE",
    });
  }
  const metadataPath = join(canonicalRuntimeDir, PRIVATE_TMUX_RUNTIME_METADATA_FILENAME);
  const binaryPath = join(canonicalRuntimeDir, "bin", "tmux");
  if (!existsSync(metadataPath) || !existsSync(binaryPath)) return null;
  const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
  const canonicalBinary = realpathSync(binaryPath);
  if (!isContainedInside(canonicalRuntimeDir, canonicalBinary)) {
    throw buildPrivateTmuxError("integrity_failed", "Retained private tmux binary escapes runtime dir", {
      code: "TMUX_PRIVATE_PATH_ESCAPE",
    });
  }
  const st = statSync(canonicalBinary);
  if (!st.isFile() || (st.mode & 0o111) === 0) {
    throw buildPrivateTmuxError(
      "permission_denied",
      `Retained private tmux binary is not executable: ${canonicalBinary}`,
      { code: "TMUX_PRIVATE_BINARY_NOT_EXECUTABLE" }
    );
  }
  if (verifySha256 && metadata.sha256) {
    const actualSha256 = sha256File(canonicalBinary);
    if (actualSha256 !== metadata.sha256) {
      throw buildPrivateTmuxError(
        "integrity_failed",
        `Retained private tmux SHA-256 mismatch for ${runtimeKey}`,
        { code: "TMUX_PRIVATE_INTEGRITY_FAILED" }
      );
    }
  }
  const terminfoCandidate = join(canonicalRuntimeDir, "terminfo");
  const terminfoDir = existsSync(terminfoCandidate) ? realpathSync(terminfoCandidate) : null;
  return {
    origin: PRIVATE_TMUX_ORIGIN.PRIVATE_BUNDLED,
    runtimeKey,
    targetKey,
    version: metadata.tmux_version || null,
    protocolVersion: Number.isInteger(metadata.protocol_version) ? metadata.protocol_version : null,
    sha256: metadata.sha256 || null,
    bytes: metadata.bytes ?? st.size,
    retainedDir: canonicalRuntimeDir,
    binaryPath: canonicalBinary,
    terminfoDir,
  };
}

function defaultListRunningCommandLines() {
  try {
    const out = execFileSync("ps", ["-axo", "command="], {
      encoding: "utf8",
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { ok: true, lines: String(out || "").split(/\r?\n/).filter(Boolean), error: null };
  } catch (error) {
    // Fail closed: never treat a failed ps read as an empty process list.
    return { ok: false, lines: [], error };
  }
}

function removeDirIfEmpty(dirPath) {
  try {
    rmdirSync(dirPath);
    return true;
  } catch (error) {
    if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error?.code)) return false;
    throw error;
  }
}

function shellSingleQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

// Scoped cleanup of ~/.otx/private-tmux/:
// Removes ONLY unreferenced, non-running private tmux runtime copies when BOTH
// sibling Host metadata inspection AND OS process-table inspection succeed.
// Fails closed (pruningDeferred: true, zero deletions) whenever ps fails, any
// sibling metadata/directory is unreadable, any sibling socket is unattributed,
// or caller passes deferReason.
export function pruneUnusedPrivateTmuxRuntimes({
  sharedSocketRoot,
  protectedRuntimeKeys = [],
  listRunningCommandLines = defaultListRunningCommandLines,
  deferReason = null,
} = {}) {
  const cacheRoot = privateTmuxCacheRoot(sharedSocketRoot);
  if (!existsSync(cacheRoot)) {
    return { removed_keys: [], kept_keys: [], pruningDeferred: false, reasons: [] };
  }

  const uncertainReasons = [];
  if (typeof deferReason === "string" && deferReason.trim()) {
    uncertainReasons.push(deferReason.trim());
  }

  const referencedKeys = new Set(
    (protectedRuntimeKeys || []).filter((key) => typeof key === "string" && key.trim())
  );

  // Inspect all remaining Host directories & terminal metadata strictly.
  const hostsDir = join(resolve(sharedSocketRoot), "hosts");
  if (existsSync(hostsDir)) {
    let hostEntries = [];
    try {
      hostEntries = readdirSync(hostsDir, { withFileTypes: true });
    } catch {
      uncertainReasons.push("host_directory_unreadable");
    }
    for (const hostEntry of hostEntries) {
      if (!hostEntry.isDirectory()) continue;
      const hostDir = join(hostsDir, hostEntry.name);
      let fileEntries = [];
      try {
        fileEntries = readdirSync(hostDir, { withFileTypes: true });
      } catch {
        uncertainReasons.push("host_directory_unreadable");
        continue;
      }
      const attributedSockets = new Set();
      const liveSockets = [];
      for (const fileEntry of fileEntries) {
        const fullPath = join(hostDir, fileEntry.name);
        if (fileEntry.isFile() && fileEntry.name.endsWith(".terminal.json")) {
          try {
            const meta = JSON.parse(readFileSync(fullPath, "utf8"));
            if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
              uncertainReasons.push("unreadable_terminal_metadata");
              continue;
            }
            if (typeof meta.tmux_runtime_key === "string" && meta.tmux_runtime_key.trim()) {
              referencedKeys.add(meta.tmux_runtime_key.trim());
            }
            if (typeof meta.socket_path === "string" && meta.socket_path.trim()) {
              attributedSockets.add(resolve(meta.socket_path));
            }
          } catch {
            // Never skip unreadable metadata and proceed to prune!
            uncertainReasons.push("unreadable_terminal_metadata");
          }
        } else {
          try {
            if (lstatSync(fullPath).isSocket()) {
              liveSockets.push(resolve(fullPath));
            }
          } catch {
            uncertainReasons.push("host_directory_unreadable");
          }
        }
      }
      for (const sock of liveSockets) {
        if (!attributedSockets.has(sock)) {
          uncertainReasons.push("unattributed_socket");
        }
      }
    }
  }

  // Inspect running OS processes strictly (never treat failure/null as empty).
  let processCheck;
  try {
    const raw = listRunningCommandLines();
    if (Array.isArray(raw)) {
      processCheck = { ok: true, lines: raw };
    } else if (raw && typeof raw === "object" && typeof raw.ok === "boolean") {
      processCheck = { ok: raw.ok, lines: Array.isArray(raw.lines) ? raw.lines : [] };
    } else {
      processCheck = { ok: false, lines: [] };
    }
  } catch {
    processCheck = { ok: false, lines: [] };
  }
  if (!processCheck.ok) {
    uncertainReasons.push("process_inspection_failed");
  }

  // Inventory all runtime directories under cacheRoot (excluding rollback-compat).
  const targetEntries = (() => {
    try {
      return readdirSync(cacheRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    } catch {
      uncertainReasons.push("cache_directory_unreadable");
      return [];
    }
  })();

  const allRuntimeEntries = [];
  for (const targetEntry of targetEntries) {
    const targetDir = join(cacheRoot, targetEntry.name);
    let keyEntries = [];
    try {
      keyEntries = readdirSync(targetDir, { withFileTypes: true });
    } catch {
      uncertainReasons.push("cache_directory_unreadable");
      continue;
    }
    for (const keyEntry of keyEntries) {
      if (!keyEntry.isDirectory()) continue;
      if (keyEntry.name === PRIVATE_TMUX_ROLLBACK_COMPAT_DIRNAME) {
        const compatMetaPath = join(targetDir, keyEntry.name, "compat.json");
        if (existsSync(compatMetaPath)) {
          try {
            const compatMeta = JSON.parse(readFileSync(compatMetaPath, "utf8"));
            if (!compatMeta || typeof compatMeta !== "object") {
              uncertainReasons.push("unreadable_rollback_metadata");
            }
          } catch {
            uncertainReasons.push("unreadable_rollback_metadata");
          }
        }
        continue;
      }
      allRuntimeEntries.push({
        targetDir,
        runtimeKey: keyEntry.name,
        runtimeDir: join(targetDir, keyEntry.name),
      });
    }
  }

  if (uncertainReasons.length > 0) {
    return {
      removed_keys: [],
      kept_keys: allRuntimeEntries.map((item) => item.runtimeKey),
      pruningDeferred: true,
      reasons: [...new Set(uncertainReasons)],
    };
  }

  const runningLines = processCheck.lines;
  const removed = [];
  const kept = [];
  const keptByTarget = new Map();

  for (const { targetDir, runtimeKey, runtimeDir } of allRuntimeEntries) {
    const canonicalRuntimeDir = existsSync(runtimeDir) ? realpathSync(runtimeDir) : runtimeDir;
    const inUseByProcess = runningLines.some(
      (line) => line.includes(runtimeDir) || line.includes(canonicalRuntimeDir)
    );
    if (referencedKeys.has(runtimeKey) || inUseByProcess) {
      kept.push(runtimeKey);
      keptByTarget.set(targetDir, (keptByTarget.get(targetDir) || 0) + 1);
      continue;
    }
    rmSync(runtimeDir, { recursive: true, force: true });
    removed.push(runtimeKey);
  }

  for (const targetEntry of targetEntries) {
    const targetDir = join(cacheRoot, targetEntry.name);
    const compatDir = join(targetDir, PRIVATE_TMUX_ROLLBACK_COMPAT_DIRNAME);
    if (existsSync(compatDir) && (keptByTarget.get(targetDir) || 0) === 0) {
      const canonicalCompatDir = realpathSync(compatDir);
      const compatInUse = runningLines.some(
        (line) => line.includes(compatDir) || line.includes(canonicalCompatDir)
      );
      if (!compatInUse) {
        rmSync(compatDir, { recursive: true, force: true });
      }
    }
    removeDirIfEmpty(targetDir);
  }
  removeDirIfEmpty(cacheRoot);
  return { removed_keys: removed, kept_keys: kept, pruningDeferred: false, reasons: [] };
}

// P881 Fix 4: When rolling back from a P881 package to an older pre-P881 package
// whose terminal-session-manager.mjs invokes bare `tmux` (or OYSTERUN_TMUX_COMMAND),
// preserve verified retained private tmux runtimes under ~/.otx/private-tmux/<target>/
// and materialize an Oysterun-internal rollback wrapper strictly inside
// ~/.otx/private-tmux/<target>/rollback-compat/tmux (mode 0700 dir; NEVER in
// ~/.local/bin or on user terminal PATH). The wrapper routes each `-S <socket>`
// command to the matching retained runtime generation (supporting multiple
// generations simultaneously) and strips its own compatDir from PATH before exec.
export function preparePreP881RollbackTmuxCompat({
  currentPackageRoot = null,
  restoredPackageRoot = null,
  sharedSocketRoot,
  configDir = null,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  if (!sharedSocketRoot) {
    return { needed: false, reason: "missing_shared_socket_root", compatDir: null, wrapperPath: null, envPatch: {} };
  }
  if (restoredPackageRoot) {
    const restoredManifest = join(
      resolve(restoredPackageRoot),
      PRIVATE_TMUX_ASSETS_REL,
      PRIVATE_TMUX_MANIFEST_FILENAME
    );
    if (existsSync(restoredManifest)) {
      return {
        needed: false,
        reason: "restored_package_supports_private_tmux",
        compatDir: null,
        wrapperPath: null,
        envPatch: {},
      };
    }
  }

  const rootDir = resolve(sharedSocketRoot);
  const targetKey = privateTmuxTargetKey(platform, arch);
  let retainedFromCurrent = null;

  if (currentPackageRoot) {
    const currentManifest = join(
      resolve(currentPackageRoot),
      PRIVATE_TMUX_ASSETS_REL,
      PRIVATE_TMUX_MANIFEST_FILENAME
    );
    if (existsSync(currentManifest)) {
      try {
        const bundled = resolveBundledPrivateTmux({
          packageRoot: currentPackageRoot,
          platform,
          arch,
          verifySha256: true,
        });
        retainedFromCurrent = ensureRetainedPrivateTmux({
          bundled,
          sharedSocketRoot: rootDir,
        });
      } catch {
        retainedFromCurrent = null;
      }
    }
  }

  const protectedKeys = new Set();
  if (retainedFromCurrent?.runtimeKey) {
    protectedKeys.add(retainedFromCurrent.runtimeKey);
  }

  // Collect retained runtime keys referenced by surviving terminals under sharedSocketRoot/hosts/.
  const hostsDir = join(rootDir, "hosts");
  if (existsSync(hostsDir)) {
    const candidateHostDirs = [];
    if (configDir) {
      const key = createHash("sha256").update(resolve(configDir)).digest("hex").slice(0, 12);
      const exactDir = join(hostsDir, key);
      if (existsSync(exactDir)) candidateHostDirs.push(exactDir);
    }
    try {
      for (const entry of readdirSync(hostsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = join(hostsDir, entry.name);
        if (!candidateHostDirs.includes(dir)) candidateHostDirs.push(dir);
      }
    } catch {
      // Ignore unreadable sibling host directories when preparing compat wrapper.
    }
    for (const hostDir of candidateHostDirs) {
      try {
        for (const fileEntry of readdirSync(hostDir, { withFileTypes: true })) {
          if (!fileEntry.isFile() || !fileEntry.name.endsWith(".terminal.json")) continue;
          try {
            const meta = JSON.parse(readFileSync(join(hostDir, fileEntry.name), "utf8"));
            if (typeof meta?.tmux_runtime_key === "string" && meta.tmux_runtime_key.trim()) {
              protectedKeys.add(meta.tmux_runtime_key.trim());
            }
          } catch {
            // Skip unreadable entry.
          }
        }
      } catch {
        // Ignore unreadable host dir.
      }
    }
  }

  // Also discover any verified retained runtimes already present in cacheRoot/<targetKey>/.
  const targetDir = join(privateTmuxCacheRoot(rootDir), targetKey);
  if (existsSync(targetDir)) {
    try {
      for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === PRIVATE_TMUX_ROLLBACK_COMPAT_DIRNAME) continue;
        protectedKeys.add(entry.name);
      }
    } catch {
      // Ignore unreadable cache dir.
    }
  }

  const verifiedRuntimes = [];
  for (const key of protectedKeys) {
    try {
      const retained = resolveRetainedPrivateTmux({
        sharedSocketRoot: rootDir,
        targetKey,
        runtimeKey: key,
        verifySha256: true,
      });
      if (retained) verifiedRuntimes.push(retained);
    } catch {
      // Skip invalid/corrupt runtime entries.
    }
  }

  const primary =
    verifiedRuntimes.find((item) => retainedFromCurrent && item.runtimeKey === retainedFromCurrent.runtimeKey) ||
    verifiedRuntimes[0] ||
    null;

  if (!primary) {
    return {
      needed: false,
      reason: "no_private_tmux_runtime_present",
      compatDir: null,
      wrapperPath: null,
      envPatch: {},
    };
  }

  const compatDir = join(targetDir, PRIVATE_TMUX_ROLLBACK_COMPAT_DIRNAME);
  ensureDir0700(rootDir);
  ensureDir0700(privateTmuxCacheRoot(rootDir));
  ensureDir0700(targetDir);
  ensureDir0700(compatDir);

  const canonicalTargetDir = realpathSync(targetDir);
  const canonicalCompatDir = realpathSync(compatDir);
  const wrapperPath = join(canonicalCompatDir, "tmux");
  const primaryBin = primary.binaryPath;
  const primaryTerminfo = primary.terminfoDir || "";

  // Pure POSIX sh wrapper:
  // 1. Strips compatDir from PATH so spawned tmux servers/shells never inherit it.
  // 2. Inspects -S <socket> and looks up matching sibling *.terminal.json to route
  //    each terminal tab to its exact retained runtime generation (supporting multiple
  //    generations simultaneously under a restored pre-P881 manager).
  // 3. Sets TERMINFO_DIRS for the selected retained runtime and execs the binary.
  const wrapperScript = [
    "#!/bin/sh",
    "set -eu",
    `COMPAT_DIR=${shellSingleQuote(canonicalCompatDir)}`,
    `TARGET_DIR=${shellSingleQuote(canonicalTargetDir)}`,
    `TARGET_BIN=${shellSingleQuote(primaryBin)}`,
    `TARGET_TERMINFO=${shellSingleQuote(primaryTerminfo)}`,
    "",
    "# Strip Oysterun internal rollback compatDir from PATH before exec.",
    'if [ -n "${PATH:-}" ]; then',
    '  CLEAN_PATH=""',
    '  OLD_IFS="$IFS"',
    '  IFS=":"',
    '  for seg in $PATH; do',
    '    if [ -n "$seg" ] && [ "$seg" != "$COMPAT_DIR" ]; then',
    '      CLEAN_PATH="${CLEAN_PATH:+${CLEAN_PATH}:}${seg}"',
    "    fi",
    "  done",
    '  IFS="$OLD_IFS"',
    '  PATH="$CLEAN_PATH"',
    "  export PATH",
    "fi",
    "",
    "# Detect -S <socket> or -S<socket> to select the exact retained runtime generation.",
    'SOCK=""',
    "NEXT_IS_SOCK=0",
    'for arg in "$@"; do',
    '  if [ "$NEXT_IS_SOCK" -eq 1 ]; then',
    '    SOCK="$arg"',
    "    break",
    "  fi",
    '  case "$arg" in',
    '    -S) NEXT_IS_SOCK=1 ;;',
    '    -S*) SOCK="${arg#-S}"; break ;;',
    "  esac",
    "done",
    "",
    'if [ -n "$SOCK" ]; then',
    '  SOCK_DIR=$(dirname "$SOCK")',
    '  if [ -d "$SOCK_DIR" ]; then',
    '    for meta in "$SOCK_DIR"/*.terminal.json; do',
    '      [ -f "$meta" ] || continue',
    '      if grep -Fq "$SOCK" "$meta" 2>/dev/null; then',
    '        KEY=$(sed -n \'s/.*"tmux_runtime_key"[[:space:]]*:[[:space:]]*"\\([A-Za-z0-9._-]*\\)".*/\\1/p\' "$meta" | head -n 1)',
    '        if [ -n "$KEY" ] && [ -x "$TARGET_DIR/$KEY/bin/tmux" ]; then',
    '          TARGET_BIN="$TARGET_DIR/$KEY/bin/tmux"',
    '          if [ -d "$TARGET_DIR/$KEY/terminfo" ]; then',
    '            TARGET_TERMINFO="$TARGET_DIR/$KEY/terminfo"',
    "          fi",
    "          break",
    "        fi",
    "      fi",
    "    done",
    "  fi",
    "fi",
    "",
    'if [ -n "$TARGET_TERMINFO" ] && [ -d "$TARGET_TERMINFO" ]; then',
    '  BASE_TI="${TERMINFO_DIRS:-/etc/terminfo:/lib/terminfo:/usr/share/terminfo}"',
    '  case ":$BASE_TI:" in',
    '    *":$TARGET_TERMINFO:"*) TERMINFO_DIRS="$BASE_TI" ;;',
    '    *) TERMINFO_DIRS="$TARGET_TERMINFO:$BASE_TI" ;;',
    "  esac",
    "  export TERMINFO_DIRS",
    "fi",
    "",
    'exec "$TARGET_BIN" "$@"',
    "",
  ].join("\n");

  chmodSync(canonicalCompatDir, 0o700);
  const tmpWrapper = `${wrapperPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpWrapper, wrapperScript, { mode: 0o700 });
  chmodSync(tmpWrapper, 0o700);
  renameSync(tmpWrapper, wrapperPath);
  chmodSync(wrapperPath, 0o700);

  const compatMetadata = {
    schema_version: 1,
    target_key: targetKey,
    primary_runtime_key: primary.runtimeKey,
    protected_runtime_keys: verifiedRuntimes.map((item) => item.runtimeKey),
    wrapper_path: wrapperPath,
    terminfo_dir: primary.terminfoDir || null,
    restored_package_root: restoredPackageRoot ? resolve(restoredPackageRoot) : null,
    config_dir: configDir ? resolve(configDir) : null,
    updated_at: new Date().toISOString(),
  };
  const compatMetaPath = join(canonicalCompatDir, "compat.json");
  const tmpCompatMeta = `${compatMetaPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpCompatMeta, `${JSON.stringify(compatMetadata, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmpCompatMeta, compatMetaPath);

  const envPatch = {
    OYSTERUN_TMUX_COMMAND: wrapperPath,
    ...(primary.terminfoDir
      ? { TERMINFO_DIRS: buildPrivateTmuxEnv({ terminfoDir: primary.terminfoDir }).TERMINFO_DIRS }
      : {}),
  };

  return {
    needed: true,
    compatDir: canonicalCompatDir,
    wrapperPath,
    primaryRuntimeKey: primary.runtimeKey,
    protectedRuntimeKeys: verifiedRuntimes.map((item) => item.runtimeKey),
    terminfoDir: primary.terminfoDir || null,
    envPatch,
  };
}

// Build a Host-service-internal child environment for a rolled-back pre-P881 Host.
// Sets OYSTERUN_TMUX_COMMAND and prepends compatDir strictly on the Host service's
// own internal child PATH (never user terminal PATH; the wrapper strips compatDir
// from PATH before exec so spawned shells never inherit it).
export function buildRollbackHostEnv(baseEnv = process.env, compat = null) {
  if (!compat?.needed || !compat.wrapperPath) return baseEnv;
  const env = buildPrivateTmuxEnv({ baseEnv, terminfoDir: compat.terminfoDir || null });
  env.OYSTERUN_TMUX_COMMAND = compat.wrapperPath;
  if (compat.compatDir) {
    const parts = String(env.PATH || "")
      .split(":")
      .filter((seg) => seg && seg !== compat.compatDir);
    env.PATH = [compat.compatDir, ...parts].join(":");
  }
  return env;
}

export function verifyPrivateTmuxExecutable({
  packageRoot = DEFAULT_PACKAGE_ROOT,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const resolved = resolveBundledPrivateTmux({ packageRoot, platform, arch, verifySha256: true });
  const env = buildPrivateTmuxEnv({ terminfoDir: resolved.terminfoDir });
  let versionOut;
  try {
    versionOut = execFileSync(resolved.binaryPath, ["-V"], {
      env,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    const classified = classifyTmuxError(error);
    throw buildPrivateTmuxError(
      classified.kind,
      `Bundled private tmux failed startup check (${classified.kind}): ${classified.detail || error.message}`,
      { cause: error, details: { targetKey: resolved.targetKey, binaryPath: resolved.binaryPath } }
    );
  }
  const expectedPrefix = `tmux ${resolved.version}`;
  if (versionOut !== expectedPrefix) {
    throw buildPrivateTmuxError(
      "integrity_failed",
      `Bundled private tmux version mismatch: expected "${expectedPrefix}", got "${versionOut}"`,
      { code: "TMUX_PRIVATE_INTEGRITY_FAILED" }
    );
  }
  return {
    ...resolved,
    reportedVersion: versionOut,
    verified: true,
  };
}
