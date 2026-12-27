#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareOysterunSemver } from "../host-service/npm-update-policy.mjs";
import { hostStoragePath } from "../host-service/storage-layout.mjs";
import {
  MACOS_CORE_MANIFEST_SCHEMA,
  acquireOrderedOperationLocks,
  adoptOrRegisterHostCoreVersion,
  canonicalPath,
  computeOpaqueHostId,
  ensurePrivateDir,
  getMacCoreLayoutPaths,
  getMacCoreVersionPaths,
  isPathInside,
  readMacCoreCatalog,
  resolveHostCoreTarget,
  verifyMacCoreVersionTree,
  writeMacCoreCatalog,
  writeMacCoreTransaction,
  writePrivateJsonAtomic,
} from "../host-service/macos-core-target.mjs";
import {
  inspectSchedulerSqliteRollbackCompatibility,
  planSqliteSchemaDowngrade,
} from "../host-service/sqlite-schema-compatibility.mjs";

// P879 §06: Standalone macOS Host Core update check, candidate binding, atomic
// per-Host activation, and SQLite/Scheduler-safe rollback pipeline.
// Completely separate from tool_scripts/install_oysterun_update.mjs so global
// npm prefix protection remains untouched.

export const MACOS_CORE_RELEASE_INDEX_SCHEMA = "oysterun.macos_core_release_index.v1";
export const MACOS_CORE_RECEIPT_SCHEMA = "oysterun.macos_core_update_receipt.v1";
export const MACOS_CORE_MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

// Pinned default Ed25519 publisher public key (SPKI PEM). Isolated tests and
// key-rotation environments may override via publicKeyPem or
// OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PEM / _PATH.
export const DEFAULT_MACOS_CORE_RELEASE_PUBLIC_KEY_PEM =
  "-----BEGIN PUBLIC KEY-----\n" +
  "MCowBQYDK2VwAyEAcE1mNfqQAnAmcKGSSnJsaWbHkryjJ0QzYzMaesGZUo4=\n" +
  "-----END PUBLIC KEY-----\n";

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function detectRunningMacOsVersion({ env = process.env, spawnFn = spawnSync } = {}) {
  if (isNonEmptyString(env?.OYSTERUN_MACOS_VERSION)) {
    const raw = env.OYSTERUN_MACOS_VERSION.trim();
    return /^\d+(?:\.\d+)*$/.test(raw) ? raw : null;
  }
  if (process.platform === "darwin") {
    try {
      const res = spawnFn("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" });
      if (!res.error && res.status === 0 && isNonEmptyString(res.stdout)) {
        const ver = res.stdout.trim();
        if (/^\d+(?:\.\d+)*$/.test(ver)) return ver;
      }
    } catch {
      return null;
    }
    return null;
  }
  return null;
}

function stableCanonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableCanonicalJson(value[k])}`)
    .join(",")}}`;
}

export function canonicalizeMacCoreReleaseIndex(index) {
  if (!index || typeof index !== "object") {
    throw new Error("Release index must be an object.");
  }
  const signedBody = {
    schema: index.schema,
    sequence: index.sequence,
    expires_at: index.expires_at,
    releases: index.releases,
  };
  return Buffer.from(`oysterun-macos-core-release-index:v1:${stableCanonicalJson(signedBody)}`, "utf8");
}

function resolveTrustedReleasePublicKey({ publicKeyPem = null, env = process.env } = {}) {
  let pem = null;
  if (isNonEmptyString(publicKeyPem)) {
    pem = publicKeyPem.trim();
  } else if (isNonEmptyString(env?.OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PEM)) {
    pem = env.OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PEM.trim();
  } else if (isNonEmptyString(env?.OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PATH)) {
    const keyPath = resolve(env.OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PATH.trim());
    if (existsSync(keyPath)) {
      pem = readFileSync(keyPath, "utf8").trim();
    } else {
      return null;
    }
  } else {
    pem = DEFAULT_MACOS_CORE_RELEASE_PUBLIC_KEY_PEM;
  }
  try {
    return createPublicKey(pem);
  } catch {
    return null;
  }
}

export function signMacCoreReleaseIndex(index, privateKeyPem) {
  const key = createPrivateKey(privateKeyPem);
  const payload = canonicalizeMacCoreReleaseIndex(index);
  const alg = key.asymmetricKeyType === "ed25519" ? null : "sha256";
  return cryptoSign(alg, payload, key).toString("base64");
}

export function verifySignedMacCoreReleaseIndex(index, { publicKeyPem = null, env = process.env } = {}) {
  if (!index || typeof index !== "object" || !isNonEmptyString(index.signature)) {
    return false;
  }
  const key = resolveTrustedReleasePublicKey({ publicKeyPem, env });
  if (!key) return false;
  const rawSig = index.signature.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawSig)) return false;
  try {
    const sigBuf = Buffer.from(rawSig, "base64");
    if (sigBuf.length === 0) return false;
    const payload = canonicalizeMacCoreReleaseIndex(index);
    const alg = key.asymmetricKeyType === "ed25519" ? null : "sha256";
    return cryptoVerify(alg, payload, key, sigBuf);
  } catch {
    return false;
  }
}

// Compute a deterministic SHA-256 over an entire staged Core directory tree
// (excluding core-manifest.json which is written at staging time), rejecting
// any symlink escaping the tree root.
export function computeMacCoreTreeDigest(treeDir) {
  const root = canonicalPath(resolve(treeDir));
  if (!existsSync(root)) {
    throw Object.assign(new Error("Staged Core tree directory does not exist."), {
      code: "staged_source_missing",
    });
  }
  const entries = [];
  const walk = (dir) => {
    const names = readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of names) {
      const fullPath = join(dir, name);
      const relPath = relative(root, fullPath).replaceAll("\\", "/");
      if (relPath === "core-manifest.json") continue;
      const lst = lstatSync(fullPath);
      if (lst.isSymbolicLink()) {
        const target = realpathSync(fullPath);
        if (!isPathInside(root, target)) {
          throw Object.assign(new Error(`Symlink ${relPath} escapes staged Core tree.`), {
            code: "symlink_escape",
          });
        }
        entries.push({ relPath, kind: "symlink", target: relative(root, target).replaceAll("\\", "/") });
      } else if (lst.isDirectory()) {
        entries.push({ relPath, kind: "dir" });
        walk(fullPath);
      } else if (lst.isFile()) {
        entries.push({ relPath, kind: "file", fullPath, mode: lst.mode & 0o777 });
      }
    }
  };
  walk(root);

  const hash = createHash("sha256");
  hash.update("oysterun-macos-core-tree:v1\n");
  for (const item of entries) {
    if (item.kind === "dir") {
      hash.update(`D\t${item.relPath}\n`);
    } else if (item.kind === "symlink") {
      hash.update(`L\t${item.relPath}\t${item.target}\n`);
    } else {
      const fileSha = sha256File(item.fullPath);
      hash.update(`F\t${item.relPath}\t${item.mode.toString(8)}\t${fileSha}\n`);
    }
  }
  return hash.digest("hex");
}

function locateExtractedCoreRoot(extractDir) {
  if (existsSync(join(extractDir, "runtime", "bin", "node")) && existsSync(join(extractDir, "app", "package.json"))) {
    return extractDir;
  }
  const children = readdirSync(extractDir).filter((n) => !n.startsWith("."));
  if (children.length === 1) {
    const nested = join(extractDir, children[0]);
    if (existsSync(join(nested, "runtime", "bin", "node")) && existsSync(join(nested, "app", "package.json"))) {
      return nested;
    }
  }
  return null;
}

export function verifySignedReleaseIndexForBoundCandidate({
  index,
  boundCandidate,
  expectedChannel,
  priorHighestSequence = 0,
  arch = process.arch,
  macosVersion = detectRunningMacOsVersion({ env }),
  nowMs = Date.now(),
  publicKeyPem = null,
  env = process.env,
} = {}) {
  if (!boundCandidate || typeof boundCandidate !== "object") {
    return { ok: false, code: "missing_candidate", error: "Missing bound Mac Core update candidate." };
  }
  if (!index || typeof index !== "object" || index.schema !== MACOS_CORE_RELEASE_INDEX_SCHEMA) {
    return { ok: false, code: "invalid_release_index", error: "Release index schema is invalid." };
  }
  if (!verifySignedMacCoreReleaseIndex(index, { publicKeyPem, env })) {
    return { ok: false, code: "invalid_index_signature", error: "Release index signature verification failed." };
  }
  if (!isNonEmptyString(index.expires_at) || !Number.isFinite(Date.parse(index.expires_at))) {
    return { ok: false, code: "invalid_index_expiry", error: "Release index is missing a valid expires_at timestamp." };
  }
  if (Date.parse(index.expires_at) <= nowMs) {
    return { ok: false, code: "expired_release_index", error: "Release index has expired." };
  }
  const indexSeq = Number(index.sequence);
  if (!Number.isSafeInteger(indexSeq) || indexSeq < 1) {
    return { ok: false, code: "invalid_index_sequence", error: "Release index sequence is invalid." };
  }
  const boundSeq = Number(boundCandidate.sequence);
  if (!Number.isSafeInteger(boundSeq) || boundSeq < 1) {
    return { ok: false, code: "invalid_candidate_sequence", error: "Bound candidate sequence is invalid." };
  }
  if (Number.isSafeInteger(priorHighestSequence) && indexSeq < priorHighestSequence) {
    return {
      ok: false,
      code: "sequence_rollback_rejected",
      error: `Release index sequence ${indexSeq} regressed behind verified catalog sequence ${priorHighestSequence}.`,
    };
  }
  if (indexSeq < boundSeq) {
    return {
      ok: false,
      code: "sequence_rollback_rejected",
      error: `Release index sequence ${indexSeq} regressed behind bound candidate sequence ${boundSeq}.`,
    };
  }
  if (indexSeq !== boundSeq) {
    return {
      ok: false,
      code: "candidate_index_mismatch",
      error: `Release index sequence ${indexSeq} does not match bound candidate sequence ${boundSeq}.`,
    };
  }

  const normalizedChannel = expectedChannel === "latest" || expectedChannel === "stable" ? "stable" : "beta";
  if (boundCandidate.channel !== normalizedChannel) {
    return {
      ok: false,
      code: "candidate_channel_changed",
      error: `Bound candidate channel (${boundCandidate.channel}) does not match requested channel (${normalizedChannel}).`,
    };
  }
  if (boundCandidate.arch !== arch) {
    return {
      ok: false,
      code: "candidate_arch_mismatch",
      error: `Bound candidate arch (${boundCandidate.arch}) does not match host arch (${arch}).`,
    };
  }
  const semverCheck = validateChannelSemverCompatibility(normalizedChannel, boundCandidate.target_version);
  if (!semverCheck.ok) {
    return { ok: false, code: semverCheck.code, error: semverCheck.error };
  }

  const entries = Array.isArray(index.releases) ? index.releases : [];
  const matching = entries.filter(
    (item) =>
      item &&
      typeof item === "object" &&
      item.channel === normalizedChannel &&
      item.platform === "darwin" &&
      item.arch === arch
  );
  if (matching.length === 0) {
    return {
      ok: false,
      code: "no_compatible_release",
      error: `No compatible macOS Core release found in signed index for channel "${normalizedChannel}" on ${arch}.`,
    };
  }
  const entry = matching[0];
  if (entry.revoked === true) {
    return {
      ok: false,
      code: "candidate_revoked",
      error: `Release ${entry.version || boundCandidate.target_version} has been revoked in the signed release index.`,
    };
  }
  const entrySha = isNonEmptyString(entry.sha256) ? entry.sha256.trim().toLowerCase() : null;
  const boundSha = isNonEmptyString(boundCandidate.target_sha256) ? boundCandidate.target_sha256.trim().toLowerCase() : null;
  const entryTreeSha = isNonEmptyString(entry.tree_sha256) ? entry.tree_sha256.trim().toLowerCase() : null;
  const boundTreeSha = isNonEmptyString(boundCandidate.tree_sha256) ? boundCandidate.tree_sha256.trim().toLowerCase() : null;
  const entryArtSig = isNonEmptyString(entry.artifact_signature) ? entry.artifact_signature.trim() : null;
  const boundArtSig = isNonEmptyString(boundCandidate.artifact_signature) ? boundCandidate.artifact_signature.trim() : null;
  const entryMinMacos = isNonEmptyString(entry.min_macos) ? entry.min_macos.trim() : "13.0";
  const boundMinMacos = isNonEmptyString(boundCandidate.min_macos) ? boundCandidate.min_macos.trim() : "13.0";

  if (
    !isNonEmptyString(entry.version) ||
    entry.version !== boundCandidate.target_version ||
    !entrySha ||
    entrySha !== boundSha ||
    !Number.isSafeInteger(entry.size_bytes) ||
    entry.size_bytes <= 0 ||
    entry.size_bytes !== boundCandidate.size_bytes ||
    entryTreeSha !== boundTreeSha ||
    entryArtSig !== boundArtSig ||
    entryMinMacos !== boundMinMacos
  ) {
    return {
      ok: false,
      code: "candidate_index_mismatch",
      error: "Bound update candidate fields do not match the signed release index entry.",
    };
  }

  if (isNonEmptyString(entry.min_macos)) {
    if (!isNonEmptyString(macosVersion)) {
      return {
        ok: false,
        code: "os_version_unreadable",
        error: "Could not determine the running macOS version to verify release compatibility.",
      };
    }
    if (compareOsVersions(macosVersion, entry.min_macos) < 0) {
      return {
        ok: false,
        code: "os_version_unsupported",
        error: `Release ${entry.version} requires macOS ${entry.min_macos} or later (current: ${macosVersion}).`,
      };
    }
  }

  return { ok: true, sequence: indexSeq, candidate: entry };
}

export function verifyMacCoreArtifactIntegrity({
  artifactPath,
  boundCandidate,
  publicKeyPem = null,
  env = process.env,
} = {}) {
  if (!boundCandidate || typeof boundCandidate !== "object") {
    return { ok: false, code: "missing_candidate", error: "Missing bound Mac Core update candidate." };
  }
  if (!isNonEmptyString(artifactPath) || !existsSync(artifactPath) || lstatSync(artifactPath).isSymbolicLink()) {
    return { ok: false, code: "artifact_invalid", error: "Update artifact is missing or is a symlink." };
  }
  const actualSize = statSync(artifactPath).size;
  if (actualSize !== boundCandidate.size_bytes) {
    return { ok: false, code: "artifact_size_mismatch", error: "Update artifact size does not match verified manifest." };
  }
  const expectedSha = isNonEmptyString(boundCandidate.target_sha256)
    ? boundCandidate.target_sha256.trim().toLowerCase()
    : null;
  if (!expectedSha || !/^[a-f0-9]{64}$/.test(expectedSha)) {
    return { ok: false, code: "invalid_release_metadata", error: "Bound candidate is missing a valid target_sha256." };
  }
  const actualSha = sha256File(artifactPath);
  if (actualSha !== expectedSha) {
    return { ok: false, code: "artifact_sha256_mismatch", error: "Update artifact SHA-256 mismatch." };
  }
  if (isNonEmptyString(boundCandidate.artifact_signature)) {
    const key = resolveTrustedReleasePublicKey({ publicKeyPem, env });
    if (!key) {
      return { ok: false, code: "artifact_signature_key_missing", error: "Trusted publisher key unavailable for artifact signature verification." };
    }
    try {
      const alg = key.asymmetricKeyType === "ed25519" ? null : "sha256";
      const okSig = cryptoVerify(
        alg,
        Buffer.from(`oysterun-macos-core-artifact:v1:${actualSha}`, "utf8"),
        key,
        Buffer.from(boundCandidate.artifact_signature.trim(), "base64")
      );
      if (!okSig) {
        return { ok: false, code: "artifact_signature_invalid", error: "Release artifact cryptographic signature verification failed." };
      }
    } catch {
      return { ok: false, code: "artifact_signature_invalid", error: "Release artifact cryptographic signature verification failed." };
    }
  }
  return { ok: true, actualSha, actualSize };
}

export function verifyMacCoreArtifactAndStagedTree({
  artifactPath,
  stagedSourceDir,
  boundCandidate,
  publicKeyPem = null,
  env = process.env,
} = {}) {
  // 1. Cryptographically verify the raw artifact BEFORE inspecting/extracting or running anything.
  const artifactCheck = verifyMacCoreArtifactIntegrity({
    artifactPath,
    boundCandidate,
    publicKeyPem,
    env,
  });
  if (!artifactCheck.ok) {
    return artifactCheck;
  }

  // 2. Verify required staged tree paths exist (pure filesystem checks; zero execution).
  if (!isNonEmptyString(stagedSourceDir) || !existsSync(stagedSourceDir)) {
    return { ok: false, code: "staged_source_missing", error: "Staged Core source directory is missing." };
  }
  const stagedNodeBin = join(stagedSourceDir, "runtime", "bin", "node");
  const stagedCliPath = join(stagedSourceDir, "app", "bin", "oysterun.mjs");
  const stagedServerPath = join(stagedSourceDir, "app", "host-service", "server.mjs");
  const stagedPkgPath = join(stagedSourceDir, "app", "package.json");
  for (const required of [stagedNodeBin, stagedCliPath, stagedServerPath, stagedPkgPath]) {
    if (!existsSync(required)) {
      return { ok: false, code: "staged_tree_incomplete", error: `Staged Core tree is missing required file: ${relative(stagedSourceDir, required)}.` };
    }
  }

  // 3. Cryptographically verify the FULL staged tree digest BEFORE executing staged runtime/bin/node!
  let actualTreeDigest;
  try {
    actualTreeDigest = computeMacCoreTreeDigest(stagedSourceDir);
  } catch (err) {
    return { ok: false, code: err?.code || "staged_tree_digest_failed", error: err?.message || "Failed to digest staged Core tree." };
  }

  // Bind stagedSourceDir cryptographically to the verified artifact:
  // a) If the signed release index bound an explicit tree_sha256, require an exact match.
  // b) Otherwise, extract the ALREADY-VERIFIED artifactPath archive and require its
  //    extracted Core tree digest to match stagedSourceDir byte-for-byte.
  if (isNonEmptyString(boundCandidate.tree_sha256)) {
    if (actualTreeDigest !== boundCandidate.tree_sha256.trim().toLowerCase()) {
      return {
        ok: false,
        code: "staged_tree_digest_mismatch",
        error: "Staged Core tree does not match the signed release manifest tree_sha256.",
      };
    }
  } else {
    const verifyTmp = mkdtempSync(join(tmpdir(), "oysterun-core-art-verify-"));
    try {
      const extractRes = spawnSync("/usr/bin/tar", ["-xzf", artifactPath, "-C", verifyTmp], {
        encoding: "utf8",
        timeout: 30_000,
      });
      if (extractRes.error || extractRes.status !== 0) {
        return {
          ok: false,
          code: "artifact_archive_invalid",
          error: "Release artifact is not a valid Core archive and has no signed tree_sha256 binding.",
        };
      }
      const extractedRoot = locateExtractedCoreRoot(verifyTmp);
      if (!extractedRoot) {
        return {
          ok: false,
          code: "artifact_archive_incomplete",
          error: "Extracted release archive does not contain a valid standalone Core tree.",
        };
      }
      const extractedTreeDigest = computeMacCoreTreeDigest(extractedRoot);
      if (extractedTreeDigest !== actualTreeDigest) {
        return {
          ok: false,
          code: "staged_tree_artifact_mismatch",
          error: "Staged Core tree does not match the verified release archive contents.",
        };
      }
    } finally {
      rmSync(verifyTmp, { recursive: true, force: true });
    }
  }

  // 4. ONLY AFTER both artifact and full staged tree digests are cryptographically verified,
  //    verify the staged Node binary is genuinely executable and runnable.
  const nodeProbe = spawnSync(stagedNodeBin, ["-v"], { encoding: "utf8", timeout: 10_000 });
  if (nodeProbe.error || nodeProbe.status !== 0 || !/^v\d+\.\d+\.\d+/.test(String(nodeProbe.stdout || "").trim())) {
    return { ok: false, code: "staged_node_unrunnable", error: "Staged Core runtime Node binary failed executability check." };
  }

  return { ok: true, tree_sha256: actualTreeDigest };
}

export function compareOsVersions(a, b) {
  const pa = String(a || "0").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "0").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

export function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function isPrereleaseSemver(version) {
  if (!isNonEmptyString(version)) return false;
  // Strip build metadata (+...) before checking for semver prerelease (-...).
  const core = version.trim().split("+")[0];
  return core.includes("-");
}

export function validateChannelSemverCompatibility(channel, version) {
  const normalizedChannel = channel === "latest" || channel === "stable" ? "stable" : "beta";
  if (normalizedChannel === "stable" && isPrereleaseSemver(version)) {
    return {
      ok: false,
      code: "channel_semver_mismatch",
      error: `Prerelease version "${version}" is not allowed on the stable channel.`,
    };
  }
  return { ok: true };
}

// Validate a signed/versioned macOS Core release index against exact channel,
// compatible semver, architecture, macOS version, expiry, revocation, and monotonic sequence (§05.2, §06.2).
export function validateMacCoreReleaseCandidate({
  index,
  expectedChannel,
  arch = process.arch,
  macosVersion = detectRunningMacOsVersion(),
  currentCoreVersion,
  currentCoreDigest = null,
  highestSeenSequence = 0,
  nowMs = Date.now(),
  verifyIndexSignature = null,
} = {}) {
  if (!index || typeof index !== "object" || index.schema !== MACOS_CORE_RELEASE_INDEX_SCHEMA) {
    return { ok: false, code: "invalid_release_index", retryable: true, error: "Release index schema is invalid." };
  }
  if (typeof verifyIndexSignature !== "function") {
    return {
      ok: false,
      code: "index_signature_verifier_required",
      retryable: false,
      error: "Release index cryptographic signature verification is required before accepting any candidate.",
    };
  }
  const sigOk = verifyIndexSignature(index);
  if (!sigOk) {
    return { ok: false, code: "invalid_index_signature", retryable: false, error: "Release index signature verification failed." };
  }
  if (!isNonEmptyString(index.expires_at) || !Number.isFinite(Date.parse(index.expires_at))) {
    return { ok: false, code: "invalid_index_expiry", retryable: true, error: "Release index is missing a valid expires_at timestamp." };
  }
  if (Date.parse(index.expires_at) <= nowMs) {
    return { ok: false, code: "expired_release_index", retryable: true, error: "Release index has expired." };
  }
  const sequence = Number(index.sequence);
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    return { ok: false, code: "invalid_index_sequence", retryable: false, error: "Release index sequence is invalid." };
  }
  if (Number.isSafeInteger(highestSeenSequence) && sequence < highestSeenSequence) {
    return { ok: false, code: "sequence_rollback_rejected", retryable: false, error: `Release index sequence ${sequence} is older than verified sequence ${highestSeenSequence}.` };
  }

  const normalizedChannel = expectedChannel === "latest" || expectedChannel === "stable" ? "stable" : "beta";
  const entries = Array.isArray(index.releases) ? index.releases : [];
  const matching = entries.filter(
    (item) =>
      item &&
      typeof item === "object" &&
      item.channel === normalizedChannel &&
      item.platform === "darwin" &&
      item.arch === arch
  );
  if (matching.length === 0) {
    return {
      ok: false,
      code: "no_compatible_release",
      retryable: false,
      error: `No compatible macOS Core release found for channel "${normalizedChannel}" on ${arch}.`,
    };
  }
  const entry = matching[0];
  if (entry.revoked === true) {
    return { ok: false, code: "candidate_revoked", retryable: false, error: `Release ${entry.version} has been revoked.` };
  }
  if (!isNonEmptyString(entry.version) || !isNonEmptyString(entry.sha256) || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
    return { ok: false, code: "invalid_release_metadata", retryable: false, error: "Release artifact metadata is incomplete." };
  }
  const semverChannelCheck = validateChannelSemverCompatibility(normalizedChannel, entry.version);
  if (!semverChannelCheck.ok) {
    return { ok: false, code: semverChannelCheck.code, retryable: false, error: semverChannelCheck.error };
  }
  if (!Number.isSafeInteger(entry.size_bytes) || entry.size_bytes <= 0) {
    return { ok: false, code: "invalid_release_size", retryable: false, error: "Release artifact size_bytes is invalid." };
  }
  if (isNonEmptyString(entry.min_macos)) {
    if (!isNonEmptyString(macosVersion)) {
      return {
        ok: false,
        code: "os_version_unreadable",
        retryable: false,
        error: "Could not determine the running macOS version to check update compatibility.",
      };
    }
    if (compareOsVersions(macosVersion, entry.min_macos) < 0) {
      return {
        ok: false,
        code: "os_version_unsupported",
        retryable: false,
        error: `Release ${entry.version} requires macOS ${entry.min_macos} or later (current: ${macosVersion}).`,
      };
    }
  }
  const cmp = compareOysterunSemver(entry.version, currentCoreVersion);
  if (cmp === null) {
    return { ok: false, code: "invalid_semver", retryable: false, error: "Cannot compare candidate and current Core versions." };
  }
  if (cmp === 0 && currentCoreDigest && currentCoreDigest !== entry.sha256.slice(0, 32)) {
    return {
      ok: false,
      code: "same_version_digest_mismatch",
      retryable: false,
      error: `Candidate ${entry.version} has a different digest than the currently active ${currentCoreVersion}; refusing silent replacement.`,
    };
  }
  if (cmp <= 0) {
    return {
      ok: true,
      update_available: false,
      channel: normalizedChannel,
      sequence,
      candidate: entry,
    };
  }
  return {
    ok: true,
    update_available: true,
    channel: normalizedChannel,
    sequence,
    candidate: entry,
  };
}

// Create an opaque bound candidate record tying check -> apply to exact UID,
// Host, source digest, channel, Beta intent generation, sequence, and SHA-256 (§06.2).
export function createBoundMacCoreCandidate({
  uid,
  opaqueHostId,
  sourceDigest,
  sourceVersion,
  channel,
  betaIntentGeneration = 0,
  sequence,
  candidate,
  ttlMs = 15 * 60 * 1000,
  nowMs = Date.now(),
} = {}) {
  const candidateId = `mcand_${randomUUID().replaceAll("-", "")}`;
  return {
    candidate_id: candidateId,
    uid,
    opaque_host_id: opaqueHostId,
    source_digest: sourceDigest,
    source_version: sourceVersion,
    channel,
    beta_intent_generation: betaIntentGeneration,
    sequence,
    target_version: candidate.version,
    target_digest: candidate.sha256.slice(0, 32),
    target_sha256: candidate.sha256,
    tree_sha256: isNonEmptyString(candidate.tree_sha256) ? candidate.tree_sha256.trim().toLowerCase() : null,
    artifact_signature: isNonEmptyString(candidate.artifact_signature) ? candidate.artifact_signature.trim() : null,
    requires_app_replacement: candidate.requires_app_replacement === true,
    min_app_version: isNonEmptyString(candidate.min_app_version) ? candidate.min_app_version.trim() : null,
    size_bytes: candidate.size_bytes,
    arch: candidate.arch,
    min_macos: candidate.min_macos || "13.0",
    download_url: candidate.url || null,
    created_at_ms: nowMs,
    expires_at_ms: nowMs + ttlMs,
  };
}

export function assertBoundCandidateValid(bound, {
  uid,
  opaqueHostId,
  sourceDigest,
  channel,
  betaIntentGeneration = 0,
  nowMs = Date.now(),
} = {}) {
  if (!bound || typeof bound !== "object") {
    throw Object.assign(new Error("Missing bound Mac Core update candidate."), { code: "missing_candidate" });
  }
  if (bound.expires_at_ms <= nowMs) {
    throw Object.assign(new Error("Update candidate has expired; check for updates again."), { code: "candidate_expired" });
  }
  if (bound.uid !== uid || bound.opaque_host_id !== opaqueHostId) {
    throw Object.assign(new Error("Update candidate belongs to a different Host or user account."), { code: "candidate_target_mismatch" });
  }
  if (bound.source_digest !== sourceDigest) {
    throw Object.assign(new Error("Active Core changed since update check; check for updates again."), { code: "candidate_source_changed" });
  }
  if (bound.channel !== channel || bound.beta_intent_generation !== betaIntentGeneration) {
    throw Object.assign(new Error("Update channel or Beta setting changed since check; check for updates again."), { code: "candidate_channel_changed" });
  }
  const semverCheck = validateChannelSemverCompatibility(channel, bound.target_version);
  if (!semverCheck.ok) {
    throw Object.assign(new Error(semverCheck.error), { code: semverCheck.code });
  }
}

export function checkDiskFreeSpace(targetDir, requiredBytes = MACOS_CORE_MIN_FREE_BYTES) {
  try {
    const stats = statfsSync(targetDir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    return { ok: freeBytes >= requiredBytes, freeBytes, requiredBytes };
  } catch {
    return { ok: true, freeBytes: null, requiredBytes };
  }
}

// Combined rollback safety assessment covering Matrix + callbacks + tool-events
// + WAL journal compatibility + oysterun.sqlite Scheduler compatibility (§06.5).
export function assessMacCoreRollbackSafety({
  configDir,
  previousPackageRoot,
  previousVersion,
  env = process.env,
} = {}) {
  const sqlitePlan = planSqliteSchemaDowngrade({
    configDir,
    sourcePackageRoot: previousPackageRoot,
    sourceVersion: previousVersion,
    env,
  });
  const schedulerCheck = inspectSchedulerSqliteRollbackCompatibility({
    configDir,
    sourcePackageRoot: previousPackageRoot,
    env,
  });
  const feasible = Boolean(sqlitePlan.feasible && schedulerCheck.feasible);
  const blocked = !sqlitePlan.feasible
    ? sqlitePlan.blocked
    : !schedulerCheck.feasible
      ? schedulerCheck.blocked
      : null;
  return {
    feasible,
    blocked,
    sqlite_plan: sqlitePlan,
    scheduler_check: schedulerCheck,
  };
}

// Execute a full transactional standalone macOS Core update for ONE Host while
// leaving every other Host's active_version_digest untouched (§06.3–06.5).
// Artifact hash/size, signature verification bound to the staged tree, and real
// stop/start/readiness adapters are MANDATORY — never omitted or mocked by default.
export async function executeMacCoreUpdateTransaction({
  coreRoot,
  configDir,
  localHostId = null,
  uid = typeof process.getuid === "function" ? process.getuid() : 0,
  boundCandidate,
  channel,
  betaIntentGeneration = 0,
  stagedSourceDir,
  artifactPath = null,
  verifySignature = null,
  stopCurrentHost = null,
  startAndVerifyCandidate = null,
  startPreviousHost = null,
  minFreeBytes = 0,
  env = process.env,
} = {}) {
  if (!isNonEmptyString(artifactPath)) {
    throw Object.assign(new Error("Verified release artifactPath is required before activating a standalone Core update."), {
      code: "artifact_verification_required",
    });
  }
  if (typeof verifySignature !== "function") {
    throw Object.assign(new Error("Cryptographic signature verification callback is required before activating a standalone Core update."), {
      code: "signature_verification_required",
    });
  }
  if (
    typeof stopCurrentHost !== "function" ||
    typeof startAndVerifyCandidate !== "function" ||
    typeof startPreviousHost !== "function"
  ) {
    throw Object.assign(new Error("Real stop/start/rollback lifecycle adapters are required for standalone Core updates."), {
      code: "lifecycle_adapter_required",
    });
  }
  if (!isNonEmptyString(stagedSourceDir) || !existsSync(stagedSourceDir)) {
    throw Object.assign(new Error("Staged Core source directory is required for standalone Core updates."), {
      code: "staged_source_missing",
    });
  }
  const canonicalConfig = canonicalPath(resolve(configDir));
  const opaqueHostId = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId });
  const opId = `mac-core-upd-${randomUUID().slice(0, 12)}`;
  const layout = getMacCoreLayoutPaths(coreRoot);
  ensurePrivateDir(layout.root);

  const lock = acquireOrderedOperationLocks(coreRoot, [
    { kind: "catalog", key: "account" },
    { kind: "host", key: opaqueHostId },
  ]);

  let currentTarget;
  let stagingDir = null;
  const targetDigest = boundCandidate.target_digest;

  try {
    currentTarget = resolveHostCoreTarget({ coreRoot, configDir: canonicalConfig, localHostId, uid });
    if (!currentTarget.resolved) {
      throw Object.assign(new Error("Active standalone Core target could not be resolved."), {
        code: currentTarget.code || "core_not_resolved",
      });
    }
    assertBoundCandidateValid(boundCandidate, {
      uid,
      opaqueHostId,
      sourceDigest: currentTarget.digest,
      channel,
      betaIntentGeneration,
    });

    const catalog = readMacCoreCatalog(coreRoot);
    const priorHighestSeq = Number(catalog.highest_verified_sequence?.[channel] || 0);
    if (boundCandidate.sequence < priorHighestSeq) {
      throw Object.assign(new Error("Candidate sequence regressed behind verified catalog sequence."), {
        code: "sequence_rollback_rejected",
      });
    }

    if (minFreeBytes > 0) {
      const disk = checkDiskFreeSpace(layout.root, minFreeBytes);
      if (!disk.ok) {
        throw Object.assign(new Error("Insufficient free disk space for standalone Core update."), {
          code: "insufficient_disk_space",
        });
      }
    }

    // Verify downloaded artifact integrity & signature bound to stagedSourceDir BEFORE stopping active Host.
    if (!existsSync(artifactPath) || lstatSync(artifactPath).isSymbolicLink()) {
      throw Object.assign(new Error("Update artifact is missing or is a symlink."), { code: "artifact_invalid" });
    }
    const actualSize = statSync(artifactPath).size;
    if (actualSize !== boundCandidate.size_bytes) {
      throw Object.assign(new Error("Update artifact size does not match verified manifest."), { code: "artifact_size_mismatch" });
    }
    const actualSha = sha256File(artifactPath);
    if (actualSha !== boundCandidate.target_sha256) {
      throw Object.assign(new Error("Update artifact SHA-256 mismatch."), { code: "artifact_sha256_mismatch" });
    }
    const stagedPkgPath = join(stagedSourceDir, "app", "package.json");
    if (!existsSync(stagedPkgPath)) {
      throw Object.assign(new Error("Staged Core tree is missing app/package.json."), { code: "staged_tree_incomplete" });
    }
    const stagedPkg = JSON.parse(readFileSync(stagedPkgPath, "utf8"));
    if (stagedPkg?.version !== boundCandidate.target_version) {
      throw Object.assign(
        new Error(`Staged Core version (${stagedPkg?.version || "missing"}) does not match verified candidate (${boundCandidate.target_version}).`),
        { code: "staged_version_mismatch" }
      );
    }
    const sigResult = await verifySignature({ artifactPath, stagedSourceDir, boundCandidate });
    if (!sigResult?.ok) {
      throw Object.assign(new Error(sigResult?.error || "Candidate code signature verification failed."), {
        code: sigResult?.code || "signature_verification_failed",
      });
    }

    writeMacCoreTransaction(coreRoot, opId, {
      stage: "prepared",
      opaque_host_id: opaqueHostId,
      source_digest: currentTarget.digest,
      source_version: currentTarget.version,
      target_digest: targetDigest,
      target_version: boundCandidate.target_version,
      channel,
    });

    // Stage immutable version tree on the same volume.
    stagingDir = join(layout.stagingDir, opId);
    ensurePrivateDir(layout.stagingDir);
    rmSync(stagingDir, { recursive: true, force: true });
    cpSync(stagedSourceDir, stagingDir, { recursive: true, dereference: false });

    const manifestPayload = {
      schema: MACOS_CORE_MANIFEST_SCHEMA,
      digest: targetDigest,
      version: boundCandidate.target_version,
      channel,
      arch: boundCandidate.arch,
      min_macos: boundCandidate.min_macos,
      sha256: boundCandidate.target_sha256,
      staged_at: new Date().toISOString(),
    };
    writePrivateJsonAtomic(join(stagingDir, "core-manifest.json"), manifestPayload);

    const destVersionPaths = getMacCoreVersionPaths(coreRoot, targetDigest);
    ensurePrivateDir(layout.versionsDir);
    if (!existsSync(destVersionPaths.versionDir)) {
      cpSync(stagingDir, destVersionPaths.versionDir, { recursive: true, dereference: false });
    }
    const verifiedTree = verifyMacCoreVersionTree(coreRoot, targetDigest, { uid });
    if (!verifiedTree.ok) {
      rmSync(destVersionPaths.versionDir, { recursive: true, force: true });
      throw Object.assign(new Error(verifiedTree.message), { code: verifiedTree.code });
    }

    writeMacCoreTransaction(coreRoot, opId, {
      stage: "staged",
      opaque_host_id: opaqueHostId,
      source_digest: currentTarget.digest,
      source_version: currentTarget.version,
      target_digest: targetDigest,
      target_version: boundCandidate.target_version,
      channel,
    });

    // Quiesce & stop ONLY the target Host.
    const stopRes = await stopCurrentHost({ opaqueHostId, configDir: canonicalConfig, currentTarget });
    if (!stopRes?.stopped) {
      throw Object.assign(new Error(stopRes?.error || "Could not verify active Host stopped before switch."), {
        code: "stop_unverified",
      });
    }

    writeMacCoreTransaction(coreRoot, opId, {
      stage: "quiesced",
      opaque_host_id: opaqueHostId,
      source_digest: currentTarget.digest,
      source_version: currentTarget.version,
      target_digest: targetDigest,
      target_version: boundCandidate.target_version,
      channel,
    });

    // Atomically switch ONLY this Host's active_version_digest (other Hosts unchanged!).
    adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: canonicalConfig,
      localHostId,
      channel,
      candidateDigest: targetDigest,
      candidateMetadata: manifestPayload,
      forceVersionSwitch: true,
      uid,
    });

    writeMacCoreTransaction(coreRoot, opId, {
      stage: "selected",
      opaque_host_id: opaqueHostId,
      source_digest: currentTarget.digest,
      source_version: currentTarget.version,
      target_digest: targetDigest,
      target_version: boundCandidate.target_version,
      channel,
    });

    // Start & verify candidate health, exact local_host_id, status=ok, host_local_ready=true.
    // Note: Remote connectivity alone failing is partial_success and NEVER triggers local rollback (§06.4).
    const health = await startAndVerifyCandidate({
      opaqueHostId,
      configDir: canonicalConfig,
      versionPaths: destVersionPaths,
      targetDigest,
      targetVersion: boundCandidate.target_version,
    });

    const observedLocalHostId = isNonEmptyString(health?.local_host_id)
      ? health.local_host_id.trim()
      : null;
    const observedVersion = isNonEmptyString(health?.version)
      ? health.version.trim()
      : null;
    const localReady =
      health?.ok === true &&
      health?.status === "ok" &&
      health?.host_local_ready === true &&
      (!localHostId || observedLocalHostId === localHostId) &&
      observedVersion === boundCandidate.target_version;

    if (localReady) {
      writeMacCoreTransaction(coreRoot, opId, {
        stage: "verified",
        opaque_host_id: opaqueHostId,
        source_digest: currentTarget.digest,
        source_version: currentTarget.version,
        target_digest: targetDigest,
        target_version: boundCandidate.target_version,
        channel,
      });

      const updatedCatalog = readMacCoreCatalog(coreRoot);
      writeMacCoreCatalog(coreRoot, {
        ...updatedCatalog,
        highest_verified_sequence: {
          ...updatedCatalog.highest_verified_sequence,
          [channel]: Math.max(priorHighestSeq, boundCandidate.sequence),
        },
      });

      writeMacCoreTransaction(coreRoot, opId, {
        stage: "committed",
        opaque_host_id: opaqueHostId,
        source_digest: currentTarget.digest,
        source_version: currentTarget.version,
        target_digest: targetDigest,
        target_version: boundCandidate.target_version,
        channel,
        remote_warning: health?.remote_ready === false ? (health?.remote_error || "remote_unavailable") : null,
      });

      return {
        schema: MACOS_CORE_RECEIPT_SCHEMA,
        operation_id: opId,
        status: health?.remote_ready === false ? "committed_partial_remote" : "committed",
        active_digest: targetDigest,
        active_version: boundCandidate.target_version,
        previous_digest: currentTarget.digest,
        previous_version: currentTarget.version,
        rolled_back: false,
        recovery_required: false,
        remote_warning: health?.remote_ready === false ? (health?.remote_error || "remote_unavailable") : null,
      };
    }

    // Candidate failed local health/identity -> assess safe rollback BEFORE reverting!
    const rollbackSafety = assessMacCoreRollbackSafety({
      configDir: canonicalConfig,
      previousPackageRoot: currentTarget.paths.appDir,
      previousVersion: currentTarget.version,
      env,
    });

    if (!rollbackSafety.feasible) {
      // §06.5: Refuse unsafe rollback, preserve current data/WAL/diagnostics, never overwrite with old snapshot!
      writeMacCoreTransaction(coreRoot, opId, {
        stage: "recovery_required",
        opaque_host_id: opaqueHostId,
        source_digest: currentTarget.digest,
        source_version: currentTarget.version,
        target_digest: targetDigest,
        target_version: boundCandidate.target_version,
        channel,
        rollback_blocked: rollbackSafety.blocked,
        health_error: health?.error || "candidate_health_failed",
      });
      return {
        schema: MACOS_CORE_RECEIPT_SCHEMA,
        operation_id: opId,
        status: "recovery_required",
        active_digest: targetDigest,
        active_version: boundCandidate.target_version,
        previous_digest: currentTarget.digest,
        previous_version: currentTarget.version,
        rolled_back: false,
        recovery_required: true,
        rollback_blocked: rollbackSafety.blocked,
        error: health?.error || "Candidate failed readiness and rollback was blocked to protect newer data.",
      };
    }

    // Safe rollback: switch ONLY this Host back to previous_version_digest & restart previous Core.
    adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: canonicalConfig,
      localHostId,
      channel,
      candidateDigest: currentTarget.digest,
      candidateMetadata: currentTarget.manifest,
      forceVersionSwitch: true,
      uid,
    });
    const prevStart = await startPreviousHost({
      opaqueHostId,
      configDir: canonicalConfig,
      versionPaths: currentTarget.paths,
      previousDigest: currentTarget.digest,
      previousVersion: currentTarget.version,
    });

    if (prevStart?.ok) {
      writeMacCoreTransaction(coreRoot, opId, {
        stage: "rolled_back",
        opaque_host_id: opaqueHostId,
        source_digest: currentTarget.digest,
        source_version: currentTarget.version,
        target_digest: targetDigest,
        target_version: boundCandidate.target_version,
        channel,
        health_error: health?.error || "candidate_health_failed",
      });
      return {
        schema: MACOS_CORE_RECEIPT_SCHEMA,
        operation_id: opId,
        status: "rolled_back",
        active_digest: currentTarget.digest,
        active_version: currentTarget.version,
        failed_digest: targetDigest,
        failed_version: boundCandidate.target_version,
        rolled_back: true,
        recovery_required: false,
        error: health?.error || "New Core failed verification; rolled back safely to previous version.",
      };
    }

    writeMacCoreTransaction(coreRoot, opId, {
      stage: "recovery_required",
      opaque_host_id: opaqueHostId,
      source_digest: currentTarget.digest,
      source_version: currentTarget.version,
      target_digest: targetDigest,
      target_version: boundCandidate.target_version,
      channel,
      health_error: health?.error || "candidate_health_failed",
      rollback_start_error: prevStart?.error || "previous_start_failed",
    });
    return {
      schema: MACOS_CORE_RECEIPT_SCHEMA,
      operation_id: opId,
      status: "recovery_required",
      active_digest: currentTarget.digest,
      active_version: currentTarget.version,
      rolled_back: false,
      recovery_required: true,
      error: "Both candidate and rollback restart failed; manual recovery required.",
    };
  } finally {
    if (stagingDir && isPathInside(layout.stagingDir, stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true });
    }
    lock.release();
  }
}

// Persist & load bound Mac Core update candidate per Host so check -> apply
// executes on the exact checked candidate ID, digest, channel, and Beta generation (§06.2).
export function getBoundCandidatePath(coreRoot, opaqueHostId) {
  const layout = getMacCoreLayoutPaths(coreRoot);
  return join(layout.hostsDir, opaqueHostId, "pending-update-candidate.json");
}

export function saveBoundMacCoreCandidate(coreRoot, boundCandidate) {
  const filePath = getBoundCandidatePath(coreRoot, boundCandidate.opaque_host_id);
  writePrivateJsonAtomic(filePath, boundCandidate);
  return filePath;
}

export function getSignedReleaseIndexPath(coreRoot, opaqueHostId) {
  const layout = getMacCoreLayoutPaths(coreRoot);
  return join(layout.hostsDir, opaqueHostId, "pending-update-release-index.json");
}

export function saveSignedMacCoreReleaseIndex(coreRoot, opaqueHostId, index) {
  const filePath = getSignedReleaseIndexPath(coreRoot, opaqueHostId);
  writePrivateJsonAtomic(filePath, index);
  return filePath;
}

export function readSignedMacCoreReleaseIndex(coreRoot, opaqueHostId) {
  const filePath = getSignedReleaseIndexPath(coreRoot, opaqueHostId);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function readBoundMacCoreCandidate(coreRoot, opaqueHostId) {
  const filePath = getBoundCandidatePath(coreRoot, opaqueHostId);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function resolveTargetHostPort(configDir, env = process.env) {
  const envPort = Number(env?.OYSTERUN_PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) return envPort;
  for (const candidate of [join(configDir, "config", "host.json"), join(configDir, "config.json")]) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      const port = Number(parsed?.port);
      if (Number.isInteger(port) && port > 0 && port < 65536) return port;
    } catch {
      // Fall through to default port.
    }
  }
  return 8802;
}

function buildMacPathAliases(targetPath) {
  const aliases = new Set();
  const add = (p) => {
    if (!isNonEmptyString(p)) return;
    const trimmed = p.trim().replace(/\/+$/, "") || "/";
    aliases.add(trimmed);
    if (trimmed.startsWith("/private/var/")) {
      aliases.add(trimmed.slice("/private".length));
    } else if (trimmed.startsWith("/var/")) {
      aliases.add(`/private${trimmed}`);
    } else if (trimmed.startsWith("/private/tmp/")) {
      aliases.add(trimmed.slice("/private".length));
    } else if (trimmed.startsWith("/tmp/")) {
      aliases.add(`/private${trimmed}`);
    }
  };
  add(targetPath);
  try {
    add(canonicalPath(resolve(targetPath)));
  } catch {
    // Ignore non-existent path during alias expansion.
  }
  return [...aliases];
}

function escapeRegExpLiteral(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function commandContainsExactPathToken(command, pathVariants) {
  if (!isNonEmptyString(command) || !Array.isArray(pathVariants) || pathVariants.length === 0) return false;
  for (const variant of pathVariants) {
    const pattern = new RegExp(`(?:^|\\s)${escapeRegExpLiteral(variant)}(?:$|\\s)`);
    if (pattern.test(command)) return true;
  }
  return false;
}

function hasOysterunHostArgv(command) {
  if (!isNonEmptyString(command)) return false;
  const normalized = command.replaceAll("\\", "/");
  return (
    /(?:^|[\s/])host-service\/server\.mjs(?:\s|$)/.test(normalized) ||
    /(?:^|[\s/])bin\/oysterun\.mjs(?:\s|$)/.test(normalized) ||
    /(?:^|[\s/])oysterun-core-launcher(?:\s|$)/.test(normalized)
  );
}

function matchesCanonicalConfigDir(rawPath, configDirAliases) {
  if (!isNonEmptyString(rawPath) || !Array.isArray(configDirAliases) || configDirAliases.length === 0) {
    return false;
  }
  const normalizedRaw = rawPath.replace(/\/+$/, "") || "/";
  const expectedSet = new Set(configDirAliases.map((p) => p.replace(/\/+$/, "") || "/"));
  if (expectedSet.has(normalizedRaw)) return true;
  const candidateAliases = buildMacPathAliases(normalizedRaw);
  return candidateAliases.some((alias) => expectedSet.has(alias.replace(/\/+$/, "") || "/"));
}

function extractEnvConfigDir(command, envDump) {
  if (!isNonEmptyString(envDump)) {
    return { present: false, value: null, ambiguous: false };
  }
  if (envDump.includes("\0")) {
    const matches = envDump
      .split("\0")
      .filter((entry) => entry.startsWith("OYSTERUN_CONFIG_DIR="))
      .map((entry) => entry.slice("OYSTERUN_CONFIG_DIR=".length));
    if (matches.length === 0) return { present: false, value: null, ambiguous: false };
    if (matches.length > 1) return { present: true, value: null, ambiguous: true };
    return { present: true, value: matches[0], ambiguous: false };
  }

  // On macOS, `ps eww -o command=` outputs `<command> <KEY=VAL> <KEY2=VAL2> ...`.
  // Strip the argv prefix so `--config-dir` or literal text in argv never shadows the real env block.
  const envSection = isNonEmptyString(command) && envDump.startsWith(command)
    ? envDump.slice(command.length)
    : envDump;
  const keyRegex = /(?:^|\s)OYSTERUN_CONFIG_DIR=/g;
  const occurrences = [];
  let m;
  while ((m = keyRegex.exec(envSection)) !== null) {
    occurrences.push(m.index + m[0].length);
  }
  if (occurrences.length === 0) return { present: false, value: null, ambiguous: false };
  if (occurrences.length > 1) return { present: true, value: null, ambiguous: true };

  const tail = envSection.slice(occurrences[0]);
  const nextVar = /\s+[A-Za-z_][A-Za-z0-9_]*=/.exec(tail);
  const rawValue = (nextVar ? tail.slice(0, nextVar.index) : tail).replace(/[\r\n]+$/, "");
  return { present: true, value: rawValue, ambiguous: false };
}

function parseUnambiguousConfigDirFlag(command, configDirAliases) {
  if (!isNonEmptyString(command)) {
    return { present: false, matches: false };
  }
  const flagRegex = /(?:^|\s)--config-dir(?==|\s|$)/g;
  const occurrences = [];
  let m;
  while ((m = flagRegex.exec(command)) !== null) {
    occurrences.push(m.index + m[0].length);
  }
  if (occurrences.length === 0) return { present: false, matches: false };
  // Conflicting / repeated --config-dir flags fail closed.
  if (occurrences.length > 1) return { present: true, matches: false };

  const rawAfterFlag = command.slice(occurrences[0]);
  let afterDelimiter;
  if (rawAfterFlag.startsWith("=")) {
    afterDelimiter = rawAfterFlag.slice(1);
  } else if (/^\s+/.test(rawAfterFlag)) {
    afterDelimiter = rawAfterFlag.replace(/^\s+/, "");
  } else {
    return { present: true, matches: false };
  }
  const tail = afterDelimiter.replace(/[\r\n]+$/, "").trimEnd();
  if (!tail) return { present: true, matches: false };

  // Case 1: `--config-dir` is the final argument (unambiguous even when the path contains spaces).
  if (matchesCanonicalConfigDir(tail, configDirAliases)) {
    return { present: true, matches: true };
  }

  // Case 2: Another CLI option flag follows `--config-dir <path>`.
  // Require strict flag syntax (`--option-name`) after whitespace AND reject any prefix that could
  // actually be a space-containing sibling path on disk (such as `<target> Backup` or `<target> --backup`).
  const sortedAliases = [...new Set(configDirAliases.map((p) => p.replace(/\/+$/, "") || "/"))].sort(
    (a, b) => b.length - a.length
  );
  for (const variant of sortedAliases) {
    const prefixPattern = new RegExp(`^${escapeRegExpLiteral(variant)}\\/?\\s+(.+)$`);
    const prefixMatch = prefixPattern.exec(tail);
    if (!prefixMatch) continue;
    const remainder = prefixMatch[1].trim();
    if (!/^--[a-z][a-z0-9-]*(?:=|\s|$)/.test(remainder)) {
      return { present: true, matches: false };
    }
    const firstRemainderToken = remainder.split(/\s+/)[0];
    if (existsSync(tail) || existsSync(`${variant} ${firstRemainderToken}`)) {
      return { present: true, matches: false };
    }
    return { present: true, matches: true };
  }
  return { present: true, matches: false };
}

export function hasExactConfigDirBinding({ command, envDump, configDirAliases }) {
  if (!Array.isArray(configDirAliases) || configDirAliases.length === 0) return false;
  const envCheck = extractEnvConfigDir(command, envDump);
  const flagCheck = parseUnambiguousConfigDirFlag(command, configDirAliases);

  // Hard env veto: if OYSTERUN_CONFIG_DIR is present and does not canonically match,
  // immediately reject — NEVER fall back to a flattened argv `--config-dir` match!
  if (envCheck.present) {
    if (envCheck.ambiguous || !matchesCanonicalConfigDir(envCheck.value, configDirAliases)) {
      return false;
    }
  }
  // Conflict veto: if `--config-dir` is present on argv and does not unambiguously match, reject!
  if (flagCheck.present && !flagCheck.matches) {
    return false;
  }
  return Boolean(
    (envCheck.present && !envCheck.ambiguous && matchesCanonicalConfigDir(envCheck.value, configDirAliases)) ||
      (flagCheck.present && flagCheck.matches)
  );
}

function inspectLiveProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) {
    return { alive: false, verified: false, reason: "invalid_or_self_pid" };
  }
  const meta = spawnSync("/bin/ps", ["-ww", "-o", "pid=,uid=,stat=,lstart=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 2000,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (meta.error || meta.status !== 0) {
    return { alive: false, verified: false, reason: "ps_not_found" };
  }
  const metaLine = String(meta.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  if (!metaLine) {
    return { alive: false, verified: false, reason: "ps_empty" };
  }
  const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(metaLine);
  if (!match) {
    return { alive: false, verified: false, reason: "ps_parse_failed" };
  }
  const observedPid = Number(match[1]);
  const uid = Number(match[2]);
  const stat = match[3];
  const start = match[4].trim();
  if (observedPid !== pid || !stat || stat.startsWith("Z") || !isNonEmptyString(start)) {
    return { alive: false, verified: false, zombie: Boolean(stat && stat.startsWith("Z")), reason: "zombie_or_mismatch" };
  }

  const cmdRes = spawnSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 2000,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (cmdRes.error || cmdRes.status !== 0) {
    return { alive: false, verified: false, reason: "ps_command_failed" };
  }
  const command = String(cmdRes.stdout || "").trim();
  if (!isNonEmptyString(command)) {
    return { alive: false, verified: false, reason: "ps_command_empty" };
  }

  let envDump = "";
  if (process.platform === "darwin") {
    const envRes = spawnSync("/bin/ps", ["eww", "-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 2000,
      env: { ...process.env, LC_ALL: "C" },
    });
    if (!envRes.error && envRes.status === 0 && typeof envRes.stdout === "string") {
      envDump = envRes.stdout;
    }
  } else if (process.platform === "linux") {
    try {
      envDump = readFileSync(`/proc/${pid}/environ`, "utf8");
    } catch {
      envDump = "";
    }
  }

  return {
    alive: true,
    pid: observedPid,
    uid,
    stat,
    start,
    command,
    envDump,
  };
}

function isVerifiedTargetHostProcess(
  procInfo,
  {
    configDirAliases,
    expectedUid,
    expectedServerAliases = null,
  } = {}
) {
  if (!procInfo || procInfo.alive !== true) return false;
  if (!Number.isInteger(procInfo.pid) || procInfo.pid <= 1 || procInfo.pid === process.pid) return false;
  if (Number.isInteger(expectedUid) && procInfo.uid !== expectedUid) return false;
  if (!isNonEmptyString(procInfo.start) || !isNonEmptyString(procInfo.command)) return false;
  if (!hasOysterunHostArgv(procInfo.command)) return false;
  if (!hasExactConfigDirBinding({ command: procInfo.command, envDump: procInfo.envDump, configDirAliases })) {
    return false;
  }
  if (Array.isArray(expectedServerAliases) && expectedServerAliases.length > 0) {
    if (!commandContainsExactPathToken(procInfo.command, expectedServerAliases)) {
      return false;
    }
  }
  return true;
}

function listTcpListenerPids(port) {
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) {
    return { ok: false, pids: [], error: "invalid_port" };
  }
  if (process.platform === "darwin") {
    const res = spawnSync("/usr/sbin/lsof", ["-nP", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
      timeout: 3000,
    });
    if (res.error) {
      return { ok: false, pids: [], error: res.error.message };
    }
    // lsof exits 1 when no matching open files/sockets exist.
    if (res.status !== 0 && res.status !== 1) {
      return { ok: false, pids: [], error: String(res.stderr || `lsof exit ${res.status}`).trim() };
    }
    const pids = [
      ...new Set(
        String(res.stdout || "")
          .split(/\s+/)
          .map((token) => Number.parseInt(token.trim(), 10))
          .filter((n) => Number.isInteger(n) && n > 1)
      ),
    ];
    return { ok: true, pids };
  }
  return { ok: false, pids: [], error: `unsupported_platform:${process.platform}` };
}

function readTargetHostPids(configDir) {
  const pids = new Set();
  for (const pidFile of [
    hostStoragePath(configDir, "run/oysterun-host.pid"),
    join(configDir, "run", "oysterun-host.pid"),
  ]) {
    if (!existsSync(pidFile)) continue;
    try {
      const parsed = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
      if (Number.isInteger(parsed) && parsed > 1) pids.add(parsed);
    } catch {
      // Ignore unreadable PID file.
    }
  }
  const desktopPidFile = join(configDir, "runtime", "desktop-host.pid");
  if (existsSync(desktopPidFile)) {
    try {
      const parsed = JSON.parse(readFileSync(desktopPidFile, "utf8"));
      const pid = Number(parsed?.pid);
      if (Number.isInteger(pid) && pid > 1) pids.add(pid);
    } catch {
      // Ignore unreadable desktop PID JSON.
    }
  }
  return [...pids];
}

async function fetchLocalHealth(port, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    if (res.status !== 200) return { reachable: true, ok: false, status: res.status, body: null };
    const body = await res.json().catch(() => null);
    return { reachable: true, ok: true, status: 200, body };
  } catch {
    return { reachable: false, ok: false, status: null, body: null };
  } finally {
    clearTimeout(timer);
  }
}

function sleepMs(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

// Real independent stop, candidate launch, live identity+health verification,
// and previous-Host recovery adapters for standalone macOS Core updates.
export function createRealMacCoreLifecycleAdapters({
  coreRoot,
  configDir,
  localHostId = null,
  env = process.env,
  healthTimeoutMs = 20_000,
  stopTimeoutMs = 12_000,
} = {}) {
  const canonicalConfig = canonicalPath(resolve(configDir));
  const configDirAliases = buildMacPathAliases(configDir);
  const expectedUid = typeof process.getuid === "function" ? process.getuid() : null;
  const port = resolveTargetHostPort(canonicalConfig, env);

  const reverifyOwnedProcessContinuity = (pid, baselineRecord) => {
    const fresh = inspectLiveProcess(pid);
    if (!fresh.alive) return { ok: false, alive: false, fresh };
    if (
      fresh.start !== baselineRecord.start ||
      fresh.command !== baselineRecord.command ||
      !isVerifiedTargetHostProcess(fresh, { configDirAliases, expectedUid })
    ) {
      return { ok: false, alive: true, replaced: true, fresh };
    }
    return { ok: true, alive: true, fresh };
  };

  const stopTargetProcesses = async ({ opaqueHostId, currentTarget } = {}) => {
    const preHealth = await fetchLocalHealth(port);
    if (preHealth.ok && preHealth.body) {
      const healthLocalId = preHealth.body.local_host_id || null;
      const healthDirKey = preHealth.body.config_dir_key || null;
      const expectedKeys = new Set(
        [opaqueHostId, currentTarget?.migratedFromOpaqueHostId, currentTarget?.binding?.opaque_host_id].filter(Boolean)
      );
      if (localHostId && healthLocalId && healthLocalId !== localHostId) {
        return {
          stopped: false,
          error: `Refusing to stop port ${port}: live Host identity (${healthLocalId}) does not match target Host (${localHostId}).`,
        };
      }
      if (healthDirKey && expectedKeys.size > 0 && !expectedKeys.has(healthDirKey)) {
        return {
          stopped: false,
          error: `Refusing to stop port ${port}: live Host config_dir_key does not match target Host.`,
        };
      }
    }

    const serviceLabel = currentTarget?.binding?.service_label || null;
    if (
      process.platform === "darwin" &&
      env?.OYSTERUN_DISABLE_LIVE_LAUNCHCTL !== "1" &&
      isNonEmptyString(serviceLabel) &&
      typeof process.getuid === "function"
    ) {
      const domainTarget = `gui/${process.getuid()}/${serviceLabel.trim()}`;
      spawnSync("/bin/launchctl", ["bootout", domainTarget], { encoding: "utf8", timeout: 10_000 });
    }

    // Positively verify ownership of EVERY candidate PID before signaling (never signal stale/unrelated PIDs).
    const candidatePids = new Set(readTargetHostPids(canonicalConfig).filter((pid) => pid !== process.pid));
    if (preHealth.reachable) {
      const listeners = listTcpListenerPids(port);
      if (listeners.ok) {
        for (const lpid of listeners.pids) {
          if (lpid !== process.pid) candidatePids.add(lpid);
        }
      }
    }

    const verifiedTargets = new Map();
    const ignoredUnownedPids = [];
    for (const pid of candidatePids) {
      const info = inspectLiveProcess(pid);
      if (isVerifiedTargetHostProcess(info, { configDirAliases, expectedUid })) {
        verifiedTargets.set(pid, {
          pid,
          start: info.start,
          command: info.command,
        });
      } else if (info.alive) {
        ignoredUnownedPids.push(pid);
      }
    }

    const signalledPids = [];
    for (const [pid, baseline] of [...verifiedTargets.entries()]) {
      const cont = reverifyOwnedProcessContinuity(pid, baseline);
      if (!cont.ok) {
        verifiedTargets.delete(pid);
        continue;
      }
      try {
        process.kill(pid, "SIGTERM");
        signalledPids.push(pid);
      } catch {
        verifiedTargets.delete(pid);
      }
    }

    const deadline = Date.now() + stopTimeoutMs;
    const forceKillAt = Date.now() + Math.min(6000, Math.floor(stopTimeoutMs / 2));
    let forceKillSent = false;
    while (Date.now() < deadline) {
      for (const [pid, baseline] of [...verifiedTargets.entries()]) {
        const cont = reverifyOwnedProcessContinuity(pid, baseline);
        if (!cont.ok) {
          // Process exited or PID was replaced — retire immediately, never signal a later occupant!
          verifiedTargets.delete(pid);
        }
      }
      const health = await fetchLocalHealth(port, 800);
      if (verifiedTargets.size === 0 && !health.reachable) {
        return {
          stopped: true,
          port,
          stopped_pids: signalledPids,
          ignored_unowned_pids: ignoredUnownedPids,
        };
      }
      if (!forceKillSent && verifiedTargets.size > 0 && Date.now() >= forceKillAt) {
        forceKillSent = true;
        for (const [pid, baseline] of [...verifiedTargets.entries()]) {
          // Re-verify exact PID + lstart + command + Host ownership immediately BEFORE SIGKILL escalation!
          const cont = reverifyOwnedProcessContinuity(pid, baseline);
          if (!cont.ok) {
            verifiedTargets.delete(pid);
            continue;
          }
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            verifiedTargets.delete(pid);
          }
        }
      }
      await sleepMs(150);
    }

    for (const [pid, baseline] of [...verifiedTargets.entries()]) {
      const cont = reverifyOwnedProcessContinuity(pid, baseline);
      if (!cont.ok) verifiedTargets.delete(pid);
    }
    const lingeringPids = [...verifiedTargets.keys()];
    const finalHealth = await fetchLocalHealth(port, 800);
    if (lingeringPids.length > 0 || finalHealth.reachable) {
      return {
        stopped: false,
        ignored_unowned_pids: ignoredUnownedPids,
        error: `Target Host did not stop cleanly on port ${port} (lingering_pids=${lingeringPids.join(",") || "none"}, port_reachable=${finalHealth.reachable}).`,
      };
    }
    return {
      stopped: true,
      port,
      stopped_pids: signalledPids,
      ignored_unowned_pids: ignoredUnownedPids,
    };
  };

  const verifyLaunchedTargetListener = ({ versionPaths }) => {
    const resolvedServerPath = versionPaths?.serverPath
      ? resolve(versionPaths.serverPath)
      : versionPaths?.appDir
        ? resolve(versionPaths.appDir, "host-service", "server.mjs")
        : null;
    if (!resolvedServerPath) {
      return { ok: false, fatal: true, error: "Target candidate versionPaths is missing serverPath/appDir." };
    }
    const expectedServerAliases = buildMacPathAliases(resolvedServerPath);
    const listeners = listTcpListenerPids(port);
    if (!listeners.ok) {
      return {
        ok: false,
        fatal: false,
        error: `Could not verify TCP listener ownership on port ${port}: ${listeners.error || "lsof_failed"}.`,
      };
    }
    if (listeners.pids.length === 0) {
      return {
        ok: false,
        fatal: false,
        error: `No live TCP listener PID found on port ${port}.`,
      };
    }
    const recordedPids = new Set(readTargetHostPids(canonicalConfig));
    const foreignListeners = [];
    for (const lpid of listeners.pids) {
      const info = inspectLiveProcess(lpid);
      const ownedByTarget = isVerifiedTargetHostProcess(info, {
        configDirAliases,
        expectedUid,
        expectedServerAliases,
      });
      if (ownedByTarget && recordedPids.has(lpid)) {
        return { ok: true, listenerPid: lpid, listenerStart: info.start };
      }
      if (!ownedByTarget) {
        foreignListeners.push(lpid);
      }
    }
    if (foreignListeners.length === listeners.pids.length) {
      return {
        ok: false,
        fatal: true,
        error: `Port ${port} is served by an unrelated process (pid=${foreignListeners.join(",")}) rather than the launched candidate Core (${resolvedServerPath}).`,
      };
    }
    return {
      ok: false,
      fatal: false,
      error: `Listener PID on port ${port} is not yet bound to target config PID files.`,
    };
  };

  const launchAndVerifyVersion = async ({ opaqueHostId, versionPaths, expectedVersion }) => {
    const startEnv = {
      ...env,
      OYSTERUN_EXECUTION_AGENT_DIRECT_START: "1",
      OYSTERUN_PRIVATE_BUNDLED_RUNTIME: "1",
      OYSTERUN_MACOS_CORE_ROOT: canonicalPath(resolve(coreRoot)),
      OYSTERUN_CONFIG_DIR: canonicalConfig,
      OYSTERUN_NODE_BIN: versionPaths.nodeBin,
      OYSTERUN_REPO_ROOT: versionPaths.appDir,
      OYSTERUN_PORT: String(port),
      OYSTERUN_START_HEALTH_TIMEOUT_MS: String(healthTimeoutMs),
    };
    const startRes = await new Promise((resolveStart) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const child = spawn(versionPaths.nodeBin, [versionPaths.cliPath, "start", "--direct"], {
        cwd: versionPaths.appDir,
        env: startEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore.
        }
        resolveStart({ status: -1, timedOut: true, stdout, stderr });
      }, healthTimeoutMs + 5000);
      child.stdout?.on("data", (d) => {
        stdout += d.toString();
      });
      child.stderr?.on("data", (d) => {
        stderr += d.toString();
      });
      child.once("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveStart({ status: -1, timedOut: false, stdout, stderr: err.message });
      });
      child.once("exit", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveStart({ status: code ?? -1, timedOut: false, stdout, stderr });
      });
    });

    if (startRes.timedOut || startRes.status !== 0) {
      await stopTargetProcesses({ opaqueHostId });
      return {
        ok: false,
        status: "degraded",
        host_local_ready: false,
        error: `Candidate Host failed to start (exit=${startRes.status}, timedOut=${startRes.timedOut}): ${(startRes.stderr || startRes.stdout || "").trim().slice(0, 300)}`,
      };
    }

    const deadline = Date.now() + healthTimeoutMs;
    let lastHealth = null;
    let lastOwnershipError = null;
    while (Date.now() < deadline) {
      const probe = await fetchLocalHealth(port, 1500);
      if (probe.ok && probe.body) {
        lastHealth = probe.body;
        const statusOk = probe.body.status === "ok" && probe.body.host_local_ready === true;
        if (statusOk) {
          const observedId = isNonEmptyString(probe.body.local_host_id)
            ? probe.body.local_host_id.trim()
            : null;
          const observedVersion = isNonEmptyString(probe.body.version)
            ? probe.body.version.trim()
            : null;
          const observedDirKey = isNonEmptyString(probe.body.config_dir_key)
            ? probe.body.config_dir_key.trim()
            : null;

          // NEVER substitute expected local_host_id or version when /health omits either field!
          if (localHostId && observedId !== localHostId) {
            await stopTargetProcesses({ opaqueHostId });
            return {
              ok: false,
              status: "degraded",
              host_local_ready: false,
              error: observedId
                ? `Candidate health local_host_id mismatch: expected ${localHostId}, got ${observedId}.`
                : `Candidate health omitted required local_host_id (expected ${localHostId}).`,
            };
          }
          if (!observedVersion || (expectedVersion && observedVersion !== expectedVersion)) {
            await stopTargetProcesses({ opaqueHostId });
            return {
              ok: false,
              status: "degraded",
              host_local_ready: false,
              error: observedVersion
                ? `Candidate health version mismatch: expected ${expectedVersion}, got ${observedVersion}.`
                : `Candidate health omitted required version${expectedVersion ? ` (expected ${expectedVersion})` : ""}.`,
            };
          }
          if (observedDirKey && isNonEmptyString(opaqueHostId) && observedDirKey !== opaqueHostId) {
            await stopTargetProcesses({ opaqueHostId });
            return {
              ok: false,
              status: "degraded",
              host_local_ready: false,
              error: `Candidate health config_dir_key mismatch: expected ${opaqueHostId}, got ${observedDirKey}.`,
            };
          }

          // Verify the responding listener actually belongs to the launched candidate target!
          const ownership = verifyLaunchedTargetListener({ versionPaths });
          if (ownership.ok) {
            return {
              ok: true,
              status: "ok",
              host_local_ready: true,
              local_host_id: observedId,
              version: observedVersion,
              listener_pid: ownership.listenerPid,
              remote_ready: probe.body.remote_ready,
              remote_error: probe.body.remote_ready === false ? (probe.body.remote_state || "remote_unavailable") : null,
            };
          }
          lastOwnershipError = ownership.error;
          if (ownership.fatal) {
            await stopTargetProcesses({ opaqueHostId });
            return {
              ok: false,
              status: "degraded",
              host_local_ready: false,
              error: ownership.error,
            };
          }
        }
      }
      await sleepMs(200);
    }

    await stopTargetProcesses({ opaqueHostId });
    return {
      ok: false,
      status: "degraded",
      host_local_ready: false,
      error:
        lastOwnershipError ||
        `Candidate Host failed live readiness verification on port ${port}${lastHealth?.status ? ` (last status=${lastHealth.status})` : ""}.`,
    };
  };

  return {
    stopCurrentHost: async ({ opaqueHostId, currentTarget }) =>
      stopTargetProcesses({ opaqueHostId, currentTarget }),
    startAndVerifyCandidate: async ({ opaqueHostId, versionPaths, targetVersion }) =>
      launchAndVerifyVersion({ opaqueHostId, versionPaths, expectedVersion: targetVersion }),
    startPreviousHost: async ({ opaqueHostId, versionPaths, previousVersion }) => {
      await stopTargetProcesses({ opaqueHostId });
      return launchAndVerifyVersion({ opaqueHostId, versionPaths, expectedVersion: previousVersion });
    },
  };
}

// CLI entrypoint invoked by host-service/server.mjs for standalone Mac Core
// check/apply/rollback without touching tool_scripts/install_oysterun_update.mjs.
const isMainModule =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const args = process.argv.slice(2);
  const subcommand = args[0] || "help";
  const readFlag = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
  };
  const runCli = async () => {
    if (subcommand === "check") {
      const coreRoot = readFlag("--core-root") || process.env.OYSTERUN_MACOS_CORE_ROOT;
      const configDir = readFlag("--config-dir") || process.env.OYSTERUN_CONFIG_DIR;
      const channel = readFlag("--channel") || "beta";
      const indexPath = readFlag("--index-path") || process.env.OYSTERUN_MACOS_CORE_RELEASE_INDEX_PATH;
      const publicKeyPath = readFlag("--public-key-path") || process.env.OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PATH;
      if (!coreRoot || !configDir) {
        throw Object.assign(new Error("--core-root and --config-dir are required."), { code: "missing_args" });
      }
      const target = resolveHostCoreTarget({ coreRoot, configDir });
      if (!target.resolved) {
        throw Object.assign(new Error(target.message || "Standalone Core target could not be resolved."), {
          code: target.code || "core_not_resolved",
        });
      }
      if (!indexPath || !existsSync(indexPath)) {
        throw Object.assign(new Error("Trusted macOS Core release index is unavailable."), {
          code: "release_index_unavailable",
        });
      }
      const index = JSON.parse(readFileSync(indexPath, "utf8"));
      const catalog = readMacCoreCatalog(coreRoot);
      const normChannel = channel === "latest" || channel === "stable" ? "stable" : "beta";
      const highestSeenSequence = Number(catalog.highest_verified_sequence?.[normChannel] || 0);
      const macosVersion = readFlag("--macos-version") || detectRunningMacOsVersion({ env: process.env });
      const verifyEnv = publicKeyPath
        ? { ...process.env, OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PATH: publicKeyPath }
        : process.env;
      const checked = validateMacCoreReleaseCandidate({
        index,
        expectedChannel: normChannel,
        arch: process.arch,
        macosVersion,
        currentCoreVersion: target.version,
        currentCoreDigest: target.digest,
        highestSeenSequence,
        verifyIndexSignature: (idx) => verifySignedMacCoreReleaseIndex(idx, { env: verifyEnv }),
      });
      if (!checked.ok) {
        process.stdout.write(`${JSON.stringify({ ok: false, ...checked })}\n`);
        process.exit(1);
      }
      let bound = null;
      if (checked.update_available) {
        bound = createBoundMacCoreCandidate({
          uid: typeof process.getuid === "function" ? process.getuid() : 0,
          opaqueHostId: target.opaqueHostId,
          sourceDigest: target.digest,
          sourceVersion: target.version,
          channel: normChannel,
          betaIntentGeneration: Number(readFlag("--beta-generation") || 0),
          sequence: checked.sequence,
          candidate: checked.candidate,
        });
        saveBoundMacCoreCandidate(coreRoot, bound);
      }
      process.stdout.write(`${JSON.stringify({ ok: true, ...checked, bound_candidate: bound })}\n`);
      return;
    }
    if (subcommand === "apply") {
      const coreRoot = readFlag("--core-root") || process.env.OYSTERUN_MACOS_CORE_ROOT;
      const configDir = readFlag("--config-dir") || process.env.OYSTERUN_CONFIG_DIR;
      const channel = readFlag("--channel") || "beta";
      let stagedSourceDir = readFlag("--staged-source") || process.env.OYSTERUN_MACOS_CORE_STAGED_SOURCE;
      const artifactPath = readFlag("--artifact-path") || process.env.OYSTERUN_MACOS_CORE_ARTIFACT_PATH;
      const publicKeyPath = readFlag("--public-key-path") || process.env.OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PATH;
      const betaGeneration = Number(readFlag("--beta-generation") || 0);
      if (!coreRoot || !configDir) {
        throw Object.assign(new Error("--core-root and --config-dir are required."), { code: "missing_args" });
      }
      const target = resolveHostCoreTarget({ coreRoot, configDir });
      if (!target.resolved) {
        throw Object.assign(new Error(target.message || "Standalone Core target could not be resolved."), {
          code: target.code || "core_not_resolved",
        });
      }
      const normChannel = channel === "latest" || channel === "stable" ? "stable" : "beta";
      const boundCandidate = readBoundMacCoreCandidate(coreRoot, target.opaqueHostId);
      if (!boundCandidate) {
        throw Object.assign(new Error("No verified bound Mac Core update candidate found; check for updates first."), {
          code: "missing_candidate",
        });
      }
      const indexPath = readFlag("--index-path") || process.env.OYSTERUN_MACOS_CORE_RELEASE_INDEX_PATH;
      const verifyEnv = publicKeyPath
        ? { ...process.env, OYSTERUN_MACOS_CORE_RELEASE_PUBLIC_KEY_PATH: publicKeyPath }
        : process.env;
      const uid = typeof process.getuid === "function" ? process.getuid() : 0;

      // STRICT CRYPTOGRAPHIC VERIFICATION ORDER BEFORE ANY EXTRACTION:
      // 1. Validate bound candidate target/source/channel/expiry & monotonic sequence.
      assertBoundCandidateValid(boundCandidate, {
        uid,
        opaqueHostId: target.opaqueHostId,
        sourceDigest: target.digest,
        channel: normChannel,
        betaIntentGeneration: betaGeneration,
      });
      const catalogBeforeExtract = readMacCoreCatalog(coreRoot);
      const priorHighestSeq = Number(catalogBeforeExtract.highest_verified_sequence?.[normChannel] || 0);
      if (boundCandidate.sequence < priorHighestSeq) {
        throw Object.assign(new Error("Candidate sequence regressed behind verified catalog sequence."), {
          code: "sequence_rollback_rejected",
        });
      }
      // 2. MANDATORY signed release index revalidation BEFORE ANY extraction!
      //    Fail closed if omitted, unreadable, invalid signature, expired, regressed sequence,
      //    revoked, or if any candidate field disagrees with the signed release index.
      if (!isNonEmptyString(indexPath)) {
        throw Object.assign(
          new Error("Signed macOS Core release index (--index-path) is required before extracting or applying an update."),
          { code: "release_index_required" }
        );
      }
      if (!existsSync(indexPath)) {
        throw Object.assign(new Error("Trusted macOS Core release index is unavailable."), {
          code: "release_index_unavailable",
        });
      }
      let signedIndex;
      try {
        signedIndex = JSON.parse(readFileSync(indexPath, "utf8"));
      } catch {
        throw Object.assign(new Error("Release index JSON is malformed."), {
          code: "invalid_release_index",
        });
      }
      const indexCheck = verifySignedReleaseIndexForBoundCandidate({
        index: signedIndex,
        boundCandidate,
        expectedChannel: normChannel,
        priorHighestSequence: priorHighestSeq,
        arch: process.arch,
        macosVersion: readFlag("--macos-version") || detectRunningMacOsVersion({ env: verifyEnv }),
        env: verifyEnv,
      });
      if (!indexCheck.ok) {
        throw Object.assign(new Error(indexCheck.error), {
          code: indexCheck.code,
        });
      }
      // 3. Cryptographically verify artifact size, SHA-256, and artifact_signature BEFORE ANY extraction!
      const preExtractArtifactCheck = verifyMacCoreArtifactIntegrity({
        artifactPath,
        boundCandidate,
        env: verifyEnv,
      });
      if (!preExtractArtifactCheck.ok) {
        throw Object.assign(new Error(preExtractArtifactCheck.error), {
          code: preExtractArtifactCheck.code,
        });
      }

      let extractedTmpDir = null;
      try {
        if (!isNonEmptyString(stagedSourceDir) && isNonEmptyString(artifactPath) && existsSync(artifactPath)) {
          extractedTmpDir = mkdtempSync(join(tmpdir(), "oysterun-core-apply-extract-"));
          const extractRes = spawnSync("/usr/bin/tar", ["-xzf", artifactPath, "-C", extractedTmpDir], {
            encoding: "utf8",
            timeout: 30_000,
          });
          if (extractRes.error || extractRes.status !== 0) {
            throw Object.assign(new Error("Release artifact could not be extracted as a valid Core archive."), {
              code: "artifact_archive_invalid",
            });
          }
          const located = locateExtractedCoreRoot(extractedTmpDir);
          if (!located) {
            throw Object.assign(new Error("Extracted release archive does not contain a valid standalone Core tree."), {
              code: "artifact_archive_incomplete",
            });
          }
          stagedSourceDir = located;
        }

        const localHostId = target.binding?.local_host_id || null;
        const lifecycleAdapters = createRealMacCoreLifecycleAdapters({
          coreRoot,
          configDir,
          localHostId,
          env: verifyEnv,
        });
        const receipt = await executeMacCoreUpdateTransaction({
          coreRoot,
          configDir,
          localHostId,
          boundCandidate,
          channel: normChannel,
          betaIntentGeneration: betaGeneration,
          stagedSourceDir,
          artifactPath,
          verifySignature: async ({ artifactPath: art, stagedSourceDir: staged, boundCandidate: bound }) =>
            verifyMacCoreArtifactAndStagedTree({
              artifactPath: art,
              stagedSourceDir: staged,
              boundCandidate: bound,
              env: verifyEnv,
            }),
          ...lifecycleAdapters,
        });
        process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
        process.exit(receipt.recovery_required || receipt.rolled_back ? 1 : 0);
      } finally {
        if (extractedTmpDir) {
          rmSync(extractedTmpDir, { recursive: true, force: true });
        }
      }
    }
    process.stderr.write("Usage: macos_core_update.mjs <check|apply> --core-root <dir> --config-dir <dir> --channel <stable|beta>\n");
    process.exit(2);
  };
  runCli().catch((err) => {
    process.stderr.write(`${JSON.stringify({ ok: false, code: err?.code || "update_failed", error: err?.message || String(err) })}\n`);
    process.exit(1);
  });
}
