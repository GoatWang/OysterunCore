import { hostStoragePath } from "./storage-layout.mjs";
import {
  chmodSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, readlinkSync, renameSync, rmSync,
  symlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
// Namespace access: fs.lchmodSync exists only on macOS, so it cannot be a named import.
import * as nodeFs from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import {
  assertContinuityFinalizable, advanceContinuity, continuityDigest,
  continuityFailure, readContinuity, writeContinuityAtomic, writeContinuityBytesAtomic,
} from "./lifecycle-continuity.mjs";
import {
  applyRollbackEnvironmentOverridesToPlistBytes,
  inspectServiceDefinition,
  restoreServiceDefinitionSnapshot,
} from "./service-definition-migration.mjs";
import { removeContinuityProbeGrant } from "./lifecycle-continuity-probe.mjs";
import { preparePreP881RollbackTmuxCompat } from "./private-tmux-runtime.mjs";
import { applyRollbackEnvironmentOverridesToBootUnit } from "./linux-boot-autostart.mjs";

import { readCompatibility, installCompatibility, retireUnusedCompatibility } from "./lifecycle-compatibility.mjs";
import { dropSqliteSchemaDowngradeBackups, planSqliteSchemaDowngrade } from "./sqlite-schema-compatibility.mjs";
import { STORAGE_JOURNAL, resolveHostStorage } from "./storage-layout.mjs";

const fail = (check, message) => { throw continuityFailure("retained_assets", check, message); };

export const CONTINUITY_PACKAGE_DIGEST_CHUNK_BYTES = 1024 * 1024;

// Hash executable bits, relative names, symlink text and every regular file.
// No symlink is followed, including npm's provider executables.
export function digestContinuityPackage(root) {
  if (!existsSync(root) || !lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) fail("package_root", "Package root must be a retained regular directory.");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(CONTINUITY_PACKAGE_DIGEST_CHUNK_BYTES);
  const digestFile = (path) => {
    const fileHash = createHash("sha256");
    const descriptor = openSync(path, "r");
    try {
      let bytesRead = 0;
      while ((bytesRead = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
        fileHash.update(buffer.subarray(0, bytesRead));
      }
    } finally {
      closeSync(descriptor);
    }
    return fileHash.digest("hex");
  };
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      const kind = stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "directory" : stat.isFile() ? "file" : null;
      if (!kind) fail("package_special_file", "Package contains an unsupported special file.");
      hash.update(JSON.stringify([relative(root, path), kind, stat.mode & 0o777]));
      if (kind === "file") hash.update(digestFile(path));
      if (kind === "link") hash.update(JSON.stringify(readlinkSync(path)));
      if (kind === "directory") visit(path);
    }
  };
  visit(root);
  return hash.digest("hex");
}

export function validateContinuityResources(receipt, configDir, activePackageRoot) {
  const r = receipt.resources;
  if (!r || !receipt.operation_root || !isAbsolute(receipt.operation_root)) fail("resources_missing", "Operation-owned recovery resources are missing.");
  const root = resolve(receipt.operation_root);
  const active = resolve(activePackageRoot);
  const prefix = resolve(active, "../../..");
  if (active !== join(prefix, "lib", "node_modules", "oysterun") ||
      dirname(root) !== prefix || !root.split("/").at(-1).startsWith(".oysterun-update-")) fail("resource_boundary", "Recovery resources escape the exact npm prefix.");
  const exact = {
    active_package_root: active,
    previous_package_root: join(root, "previous-oysterun"),
    failed_package_root: join(root, "failed-oysterun"),
    global_lock_path: join(prefix, "lib", "node_modules", ".package-lock.json"),
    saved_global_lock_path: join(root, "global-package-lock.json"),
    restart_restore_state_path: hostStoragePath(resolve(configDir), "restart-restore-state.json"),
    saved_pre_handoff_restart_restore_state_path: join(root, "pre-handoff-restart-restore-state.json"),
    saved_service_definition_authority_path: join(root, "service-definition-authority.json"),
    source_service_render_bundle_path: join(root, "source-service-render-bundle.json"),
    mutation_journal_path: join(root, "update-mutation-journal.json"),
  };
  for (const [key, value] of Object.entries(exact)) {
    if (r[key] !== value) fail("resource_binding", `Recovery ${key} differs from the operation geometry.`);
  }
  const definitionBindings = [
    r.service_definition_path,
    r.service_definition_authority_path,
    r.service_definition_snapshot_path,
  ];
  const absentDefinitionBindings = definitionBindings.every((value) => value === null);
  const partialDefinitionBindings = definitionBindings.some((value) => value === null) &&
    !absentDefinitionBindings;
  const absentDefinitionGeometry = receipt.baseline.host.service_definition_sha256 === "absent" &&
    receipt.source.service_definition_sha256 === "absent" &&
    receipt.target.service_definition_sha256 === "absent";
  if (partialDefinitionBindings || (absentDefinitionBindings && !absentDefinitionGeometry)) {
    fail("definition_binding", "Recovery definition/authority differs from the retained Host binding.");
  }
  if (!absentDefinitionBindings) {
    if (r.service_definition_path !== receipt.baseline.host.service_definition_path ||
        r.service_definition_authority_path !== hostStoragePath(resolve(configDir), "service-definition-authority.json")) fail("definition_binding", "Recovery definition/authority differs from the retained Host binding.");
    if (r.service_definition_snapshot_path !== join(root, "service-definition-snapshot.json")) fail("definition_snapshot", "Recovery definition snapshot is outside the operation root.");
  }
  if (existsSync(root) && (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink())) fail("operation_root", "Recovery root must be a regular directory.");
  return { ...r, root, active, prefix, absent_service_definition_bindings: absentDefinitionBindings };
}

export function retainContinuityFile(path, savedPath) {
  const existed = existsSync(path);
  if (existed && (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) fail("regular_snapshot", "Recovery file must be a regular file.");
  const bytes = existed ? readFileSync(path) : null;
  if (bytes) writeContinuityBytesAtomic(savedPath, bytes);
  return { path, saved_path: savedPath, existed, mode: existed ? lstatSync(path).mode & 0o777 : null,
    sha256: bytes ? continuityDigest(bytes) : null };
}

function restoreRetainedFile(binding) {
  if (!binding) fail("file_binding", "Recovery file binding is missing.");
  if (!binding.existed) { rmSync(binding.path, { force: true }); return; }
  const bytes = readFileSync(binding.saved_path);
  if (continuityDigest(bytes) !== binding.sha256) fail("file_digest", "Retained recovery file changed.");
  writeContinuityBytesAtomic(binding.path, bytes, { mode: binding.mode ?? 0o600 });
}

function preserveCopiedPackageModes(source, target) {
  const sourceStat = lstatSync(source);
  const targetStat = lstatSync(target);
  if (sourceStat.isSymbolicLink()) {
    if (!targetStat.isSymbolicLink()) fail("restore_copy_kind", "Prepared rollback package changed a symlink boundary.");
    // macOS gives each symlink its own mode bits (from the creating process's
    // umask) and the package digest records them. A copy made under a different
    // umask would never match the receipt and the rollback would stop, so restore
    // them where the platform supports it (Linux links are always 0777).
    if (typeof nodeFs.lchmodSync === "function" && (targetStat.mode & 0o777) !== (sourceStat.mode & 0o777)) {
      nodeFs.lchmodSync(target, sourceStat.mode & 0o777);
    }
    return;
  }
  if (sourceStat.isDirectory() !== targetStat.isDirectory() ||
      sourceStat.isFile() !== targetStat.isFile()) {
    fail("restore_copy_kind", "Prepared rollback package changed a file boundary.");
  }
  chmodSync(target, sourceStat.mode & 0o777);
  if (sourceStat.isDirectory()) {
    for (const name of readdirSync(source)) {
      preserveCopiedPackageModes(join(source, name), join(target, name));
    }
  }
}

// Rollback keeps the original package. A fresh copy is verified before the
// active tree is exchanged. Repeating this function after either rename is
// safe; an unknown tree is never deleted to make recovery appear successful.
export function verifyContinuityAssets({ path, operationId, configDir, activePackageRoot }) {
  const receipt = readContinuity(path, operationId);
  if (["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(receipt.state)) fail("terminal_assets", "Terminal recovery resources cannot be rewritten.");
  const r = validateContinuityResources(receipt, configDir, activePackageRoot);
  const sourceHash = receipt.source.package_tree_sha256;
  if (!sourceHash) fail("source_hash", "Prior package has no retained tree identity.");
  const activeIsSource = existsSync(r.active) && digestContinuityPackage(r.active) === sourceHash;
  // Validate the entire pair before the first mutation. A valid package alone
  // cannot authorize overwriting a changed definition or a missing snapshot.
  let snapshot = null;
  let rendered = null;
  if (!r.absent_service_definition_bindings) {
    snapshot = JSON.parse(readFileSync(r.service_definition_snapshot_path, "utf8"));
    if (continuityDigest(snapshot) !== receipt.source.definition_snapshot_digest || snapshot.definition_path !== r.service_definition_path ||
        (snapshot.existed && continuityDigest(Buffer.from(snapshot.bytes_base64, "base64")) !== snapshot.sha256)) fail("definition_snapshot_digest", "Prior service definition snapshot changed.");
    const compatible = receipt.compatibility ? readCompatibility(receipt.compatibility.descriptor_path) : null;
    const liveDigest = existsSync(r.service_definition_path) ? continuityDigest(readFileSync(r.service_definition_path)) : null;
    let verifiedPatchedSourceDigest = null;
    if (
      snapshot.existed &&
      receipt.restored_service_definition_sha256 &&
      receipt.rollback_private_tmux_compat_env
    ) {
      const recomputed = applyRollbackEnvironmentOverridesToPlistBytes(
        Buffer.from(snapshot.bytes_base64, "base64"),
        receipt.rollback_private_tmux_compat_env
      );
      if (recomputed.sha256 !== receipt.restored_service_definition_sha256) {
        fail("definition_snapshot_digest", "Bound rollback compatibility service definition digest mismatch.");
      }
      verifiedPatchedSourceDigest = recomputed.sha256;
    }
    rendered = { sha256: compatible && liveDigest === compatible.descriptor.definition_sha256
      ? compatible.descriptor.definition_sha256 : receipt.target.service_definition_sha256 || "" };
    const matchesVerifiedPatchedRestore = Boolean(verifiedPatchedSourceDigest && liveDigest === verifiedPatchedSourceDigest);
    if (!matchesVerifiedPatchedRestore && inspectServiceDefinition({ definitionPath: r.service_definition_path, snapshot, rendered }).state === "unexpected") {
      fail("definition_changed", "Live definition is outside the retained source/target pair.");
    }
  }
  const bindings = [];
  for (const key of ["runtime_identity", "service_authority", "global_lock", "fresh_restart_state"]) {
    const binding = receipt.retained_files?.[key];
    if (key === "service_authority" && r.absent_service_definition_bindings) {
      if (binding && (
        binding.path !== null ||
        binding.saved_path !== r.saved_service_definition_authority_path ||
        binding.existed !== false ||
        binding.mode !== null ||
        binding.sha256 !== null
      )) fail("definition_binding", "Absent service-definition geometry retained an unexpected authority file binding.");
      continue;
    }
    if (!binding && key === "fresh_restart_state" && !receipt.restart_attempted && activeIsSource) continue;
    if (!binding) fail("file_binding", `Retained ${key} is missing.`);
    const expectedPath = key === "runtime_identity" ? hostStoragePath(resolve(configDir), "node-npm-runtime-identity.json")
      : key === "service_authority" ? r.service_definition_authority_path
        : key === "global_lock" ? r.global_lock_path : r.restart_restore_state_path;
    if (binding.path !== expectedPath || dirname(binding.saved_path) !== r.root) fail("file_boundary", "Retained file escapes the operation boundary.");
    if (existsSync(binding.path) && (!lstatSync(binding.path).isFile() || lstatSync(binding.path).isSymbolicLink())) fail("live_file_kind", "Live recovery destination is not a regular file.");
    if (binding.existed && (!lstatSync(binding.saved_path).isFile() || lstatSync(binding.saved_path).isSymbolicLink() ||
        continuityDigest(readFileSync(binding.saved_path)) !== binding.sha256)) fail("file_digest", "Retained recovery file changed.");
    bindings.push(binding);
  }
  const binDir = join(r.prefix, "bin");
  const link = join(binDir, "oysterun");
  if (existsSync(link) && !lstatSync(link).isSymbolicLink()) fail("cli_link", "Global CLI path is not the expected symlink.");
  if (!activeIsSource && (!existsSync(r.previous_package_root) || digestContinuityPackage(r.previous_package_root) !== sourceHash)) fail("source_package_changed", "Retained prior package is missing or changed; recovery assets remain intact.");
  return { receipt, r, sourceHash, activeIsSource, snapshot, rendered, bindings, binDir, link };
}

function sourceStorageLayoutReadable(configDir, sourcePackageRoot) {
  if (resolveHostStorage(configDir).version === 1) return true;
  const supported = JSON.parse(readFileSync(join(sourcePackageRoot, "package.json"), "utf8")).oysterun_storage_layout_version;
  return supported === 2 || ((supported === undefined || supported === 1) && existsSync(join(resolve(configDir), STORAGE_JOURNAL)));
}

function sourceSchemaPlan({ receipt, configDir, sourcePackageRoot, env }) {
  const schema = planSqliteSchemaDowngrade({ configDir, sourcePackageRoot, sourceVersion: receipt.source.version, env });
  if (!schema.feasible) throw continuityFailure("retained_assets", schema.blocked.code.replace(/^p412_/, ""), schema.blocked.message);
  if (!sourceStorageLayoutReadable(configDir, sourcePackageRoot)) fail("storage_layout_unreadable", "The retained source cannot read the current Host storage layout.");
  return schema;
}

// P412: prove, without changing anything, that a paired restore can finish:
// the exact package exchange (including both an active and a failed target
// already present) and the source version reading every startup SQLite store
// after its fast recovery. Run before the Host is stopped.
export function planContinuityRestore({ path, operationId, configDir, activePackageRoot, env = process.env }) {
  const verified = verifyContinuityAssets({ path, operationId, configDir, activePackageRoot });
  const { r, activeIsSource, receipt } = verified;
  if (!activeIsSource && existsSync(r.active) && existsSync(r.failed_package_root)) {
    fail("ambiguous_active_package", "Both an active target and failed target already exist; retain both for recovery review.");
  }
  const schema = sourceSchemaPlan({ receipt, configDir, sourcePackageRoot: activeIsSource ? r.active : r.previous_package_root, env });
  return { passed: true, active_is_source: activeIsSource, schema };
}

// Cheap form of planContinuityRestore for the recovery plan shown to a user:
// no package hashing. The runner still runs the full proof before stopping.
export function assessContinuityRestoreAvailability({ receipt, configDir, activePackageRoot, env = process.env }) {
  try {
    const r = validateContinuityResources(receipt, configDir, activePackageRoot);
    const activeVersion = existsSync(join(r.active, "package.json"))
      ? JSON.parse(readFileSync(join(r.active, "package.json"), "utf8")).version : null;
    const activeIsSource = activeVersion === receipt.source.version;
    if (!activeIsSource && !(existsSync(r.previous_package_root) && lstatSync(r.previous_package_root).isDirectory())) {
      fail("source_package_changed", "Retained prior package is missing.");
    }
    if (!activeIsSource && existsSync(r.active) && existsSync(r.failed_package_root)) {
      fail("ambiguous_active_package", "Both an active target and failed target already exist; retain both for recovery review.");
    }
    sourceSchemaPlan({ receipt, configDir, sourcePackageRoot: activeIsSource ? r.active : r.previous_package_root, env });
    return { available: true };
  } catch (error) {
    return { available: false, code: error.code || "p233_restore_unprovable", message: error.message };
  }
}

// Disposable copy of the receipt-bound prior package for a rollback.
export function copyRetainedPackage(source, prepared) {
  cpSync(source, prepared, { recursive: true, dereference: false, verbatimSymlinks: true, preserveTimestamps: true });
  // Node's recursive copy applies the process umask to directories on
  // Linux (and to symlinks on macOS). Restore the receipt-bound mode bits
  // before hashing the copy; never relax the package digest to accommodate
  // that platform detail.
  preserveCopiedPackageModes(source, prepared);
}

export function restoreContinuityAssets({ path, operationId, configDir, activePackageRoot, env = process.env }) {
  const { receipt, r, sourceHash, activeIsSource, snapshot, rendered, bindings, binDir, link } = verifyContinuityAssets({ path, operationId, configDir, activePackageRoot });
  // P881 fix-r3/r4: before moving a P881 package aside for a pre-P881 continuity rollback,
  // materialize the Host-internal rollback-compat wrapper so the restored service definition
  // carries OYSTERUN_TMUX_COMMAND across launchd / systemd restarts. On idempotent repeat
  // restore (activeIsSource === true), reuse the receipt-bound allowlisted envPatch.
  const rollbackHome = env?.HOME || homedir();
  const rollbackTmuxCompat = !activeIsSource
    ? preparePreP881RollbackTmuxCompat({
        currentPackageRoot: r.active,
        restoredPackageRoot: r.previous_package_root,
        sharedSocketRoot: join(rollbackHome, ".otx"),
        configDir,
      })
    : receipt.rollback_private_tmux_compat && receipt.rollback_private_tmux_compat_env
      ? {
          needed: true,
          wrapperPath: receipt.rollback_private_tmux_compat,
          terminfoDir: null,
          envPatch: receipt.rollback_private_tmux_compat_env,
        }
      : { needed: false };
  if (!activeIsSource) {
    const prepared = join(r.root, "restore-oysterun");
    // This copy is disposable; the receipt-bound original is never consumed.
    // A crash during cp can therefore be retried without using partial bytes.
    if (existsSync(prepared) && digestContinuityPackage(prepared) !== sourceHash) rmSync(prepared, { recursive: true });
    if (!existsSync(prepared)) copyRetainedPackage(r.previous_package_root, prepared);
    if (digestContinuityPackage(prepared) !== sourceHash) fail("restore_copy", "Prepared rollback package differs from the retained source.");
    if (existsSync(r.active)) {
      if (existsSync(r.failed_package_root)) fail("ambiguous_active_package", "Both an active target and failed target already exist; retain both for recovery review.");
      renameSync(r.active, r.failed_package_root);
    }
    renameSync(prepared, r.active);
  }
  mkdirSync(binDir, { recursive: true });
  rmSync(link, { force: true });
  symlinkSync(relative(binDir, join(r.active, "bin", "oysterun.mjs")), link);
  let restoredDef = null;
  if (!r.absent_service_definition_bindings) {
    restoredDef = restoreServiceDefinitionSnapshot({
      definitionPath: r.service_definition_path,
      snapshot,
      rendered,
      environmentOverrides: rollbackTmuxCompat?.needed ? rollbackTmuxCompat.envPatch : null,
    });
  }
  for (const binding of bindings) restoreRetainedFile(binding);
  if (
    restoredDef?.compat_environment_applied &&
    restoredDef.restored_sha256 &&
    r.service_definition_authority_path &&
    existsSync(r.service_definition_authority_path)
  ) {
    try {
      const authority = JSON.parse(readFileSync(r.service_definition_authority_path, "utf8"));
      writeContinuityAtomic(r.service_definition_authority_path, {
        ...authority,
        service_definition_sha256: restoredDef.restored_sha256,
        rollback_private_tmux_compat_wrapper: rollbackTmuxCompat.wrapperPath,
      });
    } catch {
      /* leave non-JSON authority untouched */
    }
  }
  if (rollbackTmuxCompat?.needed) {
    try {
      applyRollbackEnvironmentOverridesToBootUnit({
        homeDir: rollbackHome,
        environmentOverrides: rollbackTmuxCompat.envPatch,
      });
    } catch {
      /* Linux systemd boot unit update is best-effort when absent or non-systemd */
    }
  }
  if (receipt.compatibility) installCompatibility(readCompatibility(receipt.compatibility.descriptor_path));
  writeContinuityAtomic(path, {
    ...receipt,
    paired_restore_completed_at: new Date().toISOString(),
    ...(rollbackTmuxCompat?.needed
      ? {
          rollback_private_tmux_compat: rollbackTmuxCompat.wrapperPath,
          rollback_private_tmux_compat_env: rollbackTmuxCompat.envPatch,
          ...(restoredDef?.restored_sha256
            ? { restored_service_definition_sha256: restoredDef.restored_sha256 }
            : {}),
        }
      : {}),
  });
  return {
    passed: true,
    source_package_sha256: sourceHash,
    version: receipt.source.version,
    rollbackTmuxCompat,
  };
}

export function finalizeContinuityAssets({ path, operationId, configDir, activePackageRoot, env = process.env }) {
  const receipt = assertContinuityFinalizable(path, operationId);
  retireUnusedCompatibility(configDir);
  // The kept version no longer needs a fast SQLite recovery path.
  dropSqliteSchemaDowngradeBackups({ configDir, env });
  if (receipt.operation_root) {
    const r = validateContinuityResources(receipt, configDir, activePackageRoot);
    rmSync(r.root, { recursive: true, force: true });
  }
  removeContinuityProbeGrant(configDir, operationId);
  if (receipt.restart_only_snapshot) {
    if (receipt.restart_only_snapshot.saved_path !== `${path}.restore`) fail("restart_snapshot_boundary", "Restart snapshot is outside its exact operation path.");
    rmSync(receipt.restart_only_snapshot.saved_path, { force: true });
  }
  return receipt.state === "CLEANED" ? receipt : advanceContinuity(path, operationId, "CLEANED", { recovery_assets_removed: true });
}
