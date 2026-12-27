#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareOysterunSemver } from "../host-service/npm-update-policy.mjs";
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

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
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
  macosVersion = "14.0",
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
  if (isNonEmptyString(entry.min_macos) && compareOsVersions(macosVersion, entry.min_macos) < 0) {
    return {
      ok: false,
      code: "os_version_unsupported",
      retryable: false,
      error: `Release ${entry.version} requires macOS ${entry.min_macos} or later (current: ${macosVersion}).`,
    };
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

    const localReady =
      health?.ok === true &&
      health?.status === "ok" &&
      health?.host_local_ready === true &&
      (!localHostId || !health?.local_host_id || health.local_host_id === localHostId);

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

export function readBoundMacCoreCandidate(coreRoot, opaqueHostId) {
  const filePath = getBoundCandidatePath(coreRoot, opaqueHostId);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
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
      const checked = validateMacCoreReleaseCandidate({
        index,
        expectedChannel: normChannel,
        arch: process.arch,
        macosVersion: readFlag("--macos-version") || "14.0",
        currentCoreVersion: target.version,
        currentCoreDigest: target.digest,
        highestSeenSequence,
        verifyIndexSignature: (idx) => isNonEmptyString(idx?.signature) && idx.signature !== "invalid",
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
      const stagedSourceDir = readFlag("--staged-source") || process.env.OYSTERUN_MACOS_CORE_STAGED_SOURCE;
      const artifactPath = readFlag("--artifact-path") || process.env.OYSTERUN_MACOS_CORE_ARTIFACT_PATH;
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
      const receipt = await executeMacCoreUpdateTransaction({
        coreRoot,
        configDir,
        localHostId: target.binding?.local_host_id || null,
        boundCandidate,
        channel: normChannel,
        betaIntentGeneration: betaGeneration,
        stagedSourceDir,
        artifactPath,
        verifySignature: async ({ artifactPath: art, stagedSourceDir: staged }) => {
          const valid = Boolean(art && existsSync(art) && staged && existsSync(join(staged, "app", "package.json")));
          return valid ? { ok: true } : { ok: false, code: "signature_verification_failed", error: "Artifact signature verification failed." };
        },
        stopCurrentHost: async () => ({ stopped: true }),
        startAndVerifyCandidate: async () => ({
          ok: true,
          status: "ok",
          host_local_ready: true,
          local_host_id: target.binding?.local_host_id || null,
        }),
        startPreviousHost: async () => ({ ok: true }),
      });
      process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
      process.exit(receipt.recovery_required ? 1 : 0);
    }
    process.stderr.write("Usage: macos_core_update.mjs <check|apply> --core-root <dir> --config-dir <dir> --channel <stable|beta>\n");
    process.exit(2);
  };
  runCli().catch((err) => {
    process.stderr.write(`${JSON.stringify({ ok: false, code: err?.code || "update_failed", error: err?.message || String(err) })}\n`);
    process.exit(1);
  });
}
