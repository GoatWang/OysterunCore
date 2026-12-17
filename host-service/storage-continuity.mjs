import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  rebindableLifecycleReceipt,
  resolveLifecycleStorageReference,
} from "./storage-layout.mjs";
import { readContinuity, continuityDigest } from "./lifecycle-continuity.mjs";
import { verifyContinuityAssets } from "./lifecycle-continuity-assets.mjs";
import {
  rebindStorageObject,
  rebindStorageReference,
} from "./storage-references.mjs";

// Rebind current resource references only. The captured source baseline and its
// digest, immutable package snapshots and retained file digests remain history.
// A pre-check passes the in-flight operation whose package switch has not
// happened yet; its asset proof belongs to the real migration after the switch.
export function createContinuityStorageRebinder(
  root,
  binding,
  { pendingOperationId = null } = {}
) {
  root = resolve(root);
  return ({ file, body, generation }) => {
    const receiptName = rebindableLifecycleReceipt(file);
    if (!receiptName)
      throw new Error("Unrecognized lifecycle storage migration family");
    const { operationId } = receiptName;
    const snapshot = receiptName.kind !== "receipt";
    const sourcePath = join(
      root,
      `operation_logs/continuity-${operationId}.json`
    );
    const receipt = readContinuity(sourcePath, operationId);
    if (
      resolve(receipt.baseline.host.config_dir) !== root ||
      receipt.baseline.host.port !== binding.port ||
      receipt.baseline.host.stack !== binding.stack
    )
      throw new Error("Lifecycle storage migration Host binding mismatch");
    if (
      !snapshot &&
      receipt.operation_root &&
      !["CLEANED", "ROLLED_BACK_HEALTHY"].includes(receipt.state) &&
      operationId !== pendingOperationId
    ) {
      if (!binding.package_root)
        throw new Error(
          "Lifecycle storage migration requires the exact active package"
        );
      verifyContinuityAssets({
        path: sourcePath,
        operationId,
        configDir: root,
        activePackageRoot: binding.package_root,
      });
    }
    // Snapshot bytes stay exact: the retained digest authenticates them.
    if (snapshot) return body;
    const next = rebindStorageObject(receipt, root, {
      reverse: generation === "legacy",
    });
    // A generic field named path is never rewritten in arbitrary JSON. These
    // bindings are typed and verified here by the owning lifecycle protocol.
    for (const value of Object.values(next.retained_files || {})) {
      if (value?.path)
        value.path = rebindStorageReference(value.path, root, {
          reverse: generation === "legacy",
        });
    }
    if (next.restart_only_snapshot?.path)
      next.restart_only_snapshot.path = rebindStorageReference(
        next.restart_only_snapshot.path,
        root,
        { reverse: generation === "legacy" }
      );
    const definition = receipt.storage_binding_migration?.service_definition;
    if (generation === "legacy" && definition) {
      next.target.service_definition_sha256 = definition.previous_target_sha256;
      if (next.transaction_kind === "restart_only")
        next.source.service_definition_sha256 =
          definition.previous_source_sha256;
    }
    next.storage_binding_migration = {
      schema: "oysterun_lifecycle_storage_rebind",
      version: 1,
      source_receipt_sha256: continuityDigest(
        readFileSync(resolveLifecycleStorageReference(sourcePath))
      ),
      original_baseline_digest: receipt.baseline_digest,
      generation,
      root,
      ...(definition && generation === "legacy"
        ? { service_definition: { ...definition, reversed: true } }
        : {}),
      ...(definition &&
      generation !== "legacy" &&
      /^[0-9a-f-]{36}$/.test(definition.plan_generation || "")
        ? {
            previous_service_binding: {
              ...definition,
              plan_path: join(
                root,
                "credentials/lifecycle/storage-v2-service-history",
                definition.plan_generation + ".json"
              ),
            },
          }
        : {}),
    };
    if (
      next.baseline_digest !== receipt.baseline_digest ||
      JSON.stringify(next.baseline) !== JSON.stringify(receipt.baseline)
    )
      throw new Error(
        "Storage migration cannot rewrite a captured lifecycle baseline"
      );
    return Buffer.from(JSON.stringify(next, null, 2) + "\n");
  };
}
