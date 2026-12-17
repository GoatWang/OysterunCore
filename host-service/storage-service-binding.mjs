import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { hostStoragePath, hostStorageArea } from "./storage-layout.mjs";
import { copyAtomicPrivateFile, writeAtomicJsonFile } from "./atomic-file.mjs";
import {
  buildServiceRenderBundle,
  getServiceDefinitionIdentity,
} from "./lifecycle-service-render-bundle.mjs";
import {
  renderServiceDefinition,
  snapshotServiceDefinition,
  commitServiceDefinitionMigration,
  restoreServiceDefinitionSnapshot,
} from "./service-definition-migration.mjs";
import { verifyPersistedNodeNpmRuntimeIdentityAuthoritatively } from "./node-npm-runtime-identity.mjs";
import {
  readContinuity,
  writeContinuityAtomic,
  continuityDigest,
} from "./lifecycle-continuity.mjs";

const PLAN = "credentials/lifecycle/storage-v2-service.json";
const SNAPSHOT = "credentials/lifecycle/storage-v2-service-source.json";
export function finalizeHostStorageServiceBinding(
  { root, layout, binding, target, transaction },
  {
    env = process.env,
    homeDir = homedir(),
    platform = process.platform,
    verifyIdentity = verifyPersistedNodeNpmRuntimeIdentityAuthoritatively,
    buildBundle = buildServiceRenderBundle,
    checkpoint = () => {},
  } = {}
) {
  // Linux uses the existing PID supervisor. Do not introduce systemd or install
  // a service definition where no existing service owns one.
  if (platform !== "darwin") return;
  const geometry = getServiceDefinitionIdentity({
    stackName: binding.stack,
    configDir: root,
    homeDir,
  });
  if (geometry.serviceLabel !== binding.service_label)
    throw new Error("Storage service definition label mismatch");
  const planPath = join(root, PLAN);
  if (!existsSync(geometry.definitionPath) && !existsSync(planPath)) return;
  let plan;
  if (existsSync(planPath)) {
    plan = JSON.parse(readFileSync(planPath, "utf8"));
    if (
      plan.generation !== layout.generation &&
      transaction?.previous_generation === plan.generation
    ) {
      if (
        !/^[0-9a-f-]{36}$/.test(plan.generation) ||
        plan.root !== root ||
        plan.definition_path !== geometry.definitionPath ||
        plan.service_label !== binding.service_label
      )
        throw new Error("Previous storage service generation mismatch");
      const archive = join(
        root,
        "credentials/lifecycle/storage-v2-service-history",
        plan.generation
      );
      copyAtomicPrivateFile(planPath, archive + ".json");
      copyAtomicPrivateFile(plan.snapshot_path, archive + "-source.json");
      writeAtomicJsonFile(archive + "-manifest.json", {
        generation: plan.generation,
        original_plan_path: planPath,
        archived_plan_path: archive + ".json",
        original_snapshot_path: plan.snapshot_path,
        archived_snapshot_path: archive + "-source.json",
      });
      plan = null;
    }
    if (
      plan &&
      (plan.root !== root ||
        plan.generation !== layout.generation ||
        plan.definition_path !== geometry.definitionPath ||
        plan.service_label !== binding.service_label)
    )
      throw new Error("Storage service rebind journal mismatch");
  }
  if (!plan) {
    const toolchain = verifyIdentity({ configDir: root, env });
    const source = snapshotServiceDefinition({
      definitionPath: geometry.definitionPath,
      snapshotPath: join(root, SNAPSHOT),
    });
    checkpoint("service-source-snapshot");
    const manifest = JSON.parse(
      readFileSync(join(binding.package_root, "package.json"), "utf8")
    );
    const version =
      manifest.version ||
      JSON.parse(
        readFileSync(
          join(binding.package_root, "host-service/package.json"),
          "utf8"
        )
      ).version;
    const bundle = buildBundle({
      toolchain,
      stackName: binding.stack,
      registry: {
        source: "installed_package",
        override_active: Boolean(env.OYSTERUN_UPDATE_REGISTRY_URL),
        url: env.OYSTERUN_UPDATE_REGISTRY_URL,
      },
      packageRoot: binding.package_root,
      packageVersion: version,
      configDir: root,
      configPath: hostStoragePath(root, "config.json"),
      port: binding.port,
      environment: {
        ...env,
        ...(target
          ? {
              OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: target.matrix_path,
              OYSTERUN_ROUTEC_STACK_ROOT: target.stack_root,
              OYSTERUN_ROUTEC_STACK_NAME: target.stack,
            }
          : {}),
        OYSTERUN_CONFIG_DIR: root,
        OYSTERUN_NODE_NPM_IDENTITY_PATH: hostStoragePath(
          root,
          "node-npm-runtime-identity.json"
        ),
      },
      homeDir,
    });
    const renderedTarget = renderServiceDefinition(bundle);
    plan = {
      schema: "oysterun_storage_service_rebind",
      version: 1,
      root,
      generation: layout.generation,
      definition_path: geometry.definitionPath,
      service_label: binding.service_label,
      source_sha256: source.sha256,
      snapshot_path: join(root, SNAPSHOT),
      bundle,
      target_sha256: renderedTarget.sha256,
    };
    writeAtomicJsonFile(planPath, plan);
  }
  checkpoint("service-plan");
  const snapshot = JSON.parse(readFileSync(plan.snapshot_path, "utf8"));
  const rendered = renderServiceDefinition(plan.bundle);
  if (
    rendered.sha256 !== plan.target_sha256 ||
    snapshot.sha256 !== plan.source_sha256
  )
    throw new Error("Storage service rebind plan integrity mismatch");
  const current = continuityDigest(readFileSync(plan.definition_path));
  if (current !== rendered.sha256)
    commitServiceDefinitionMigration({
      definitionPath: plan.definition_path,
      snapshot,
      rendered,
    });
  checkpoint("service-definition");
  const operations = hostStorageArea(root, "lifecycle");
  for (const name of existsSync(operations) ? readdirSync(operations) : []) {
    const match = /^continuity-([a-zA-Z0-9-]+)\.json$/.exec(name);
    if (!match) continue;
    const path = join(operations, name),
      receipt = readContinuity(path, match[1]);
    if (["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(receipt.state))
      continue;
    if (
      resolve(receipt.baseline.host.config_dir) !== root ||
      receipt.baseline.host.port !== binding.port ||
      receipt.baseline.host.stack !== binding.stack ||
      receipt.storage_binding_migration?.generation !== layout.generation
    )
      throw new Error(
        "Active lifecycle receipt is outside storage service rebind"
      );
    const prior = receipt.storage_binding_migration.service_definition;
    if (
      !prior &&
      receipt.target.service_definition_sha256 !== plan.source_sha256
    )
      throw new Error(
        "Lifecycle target definition does not match the verified service source"
      );
    receipt.storage_binding_migration.service_definition = prior || {
      previous_target_sha256: receipt.target.service_definition_sha256,
      previous_source_sha256: receipt.source.service_definition_sha256,
      target_sha256: rendered.sha256,
      plan_path: planPath,
      plan_generation: layout.generation,
    };
    receipt.target.service_definition_sha256 = rendered.sha256;
    if (receipt.transaction_kind === "restart_only")
      receipt.source.service_definition_sha256 = rendered.sha256;
    writeContinuityAtomic(path, receipt);
    checkpoint("service-receipt");
  }
  const authority = hostStoragePath(root, "service-definition-authority.json");
  writeAtomicJsonFile(authority, {
    schema_version: 1,
    package_version: plan.bundle.artifact.package_version,
    package_manifest_sha256: plan.bundle.artifact.integrity_sha256,
    service_label: binding.service_label,
    service_definition_path: plan.definition_path,
    service_definition_sha256: rendered.sha256,
    runtime_identity_digest: plan.bundle.runtime.toolchain_identity_digest,
    committed_at: new Date().toISOString(),
    storage_generation: layout.generation,
  });
  checkpoint("service-authority");
}

export function reverseHostStorageServiceBinding({ root }) {
  const path = join(root, PLAN);
  if (!existsSync(path)) return;
  const plan = JSON.parse(readFileSync(path, "utf8"));
  if (
    plan.root !== root ||
    plan.schema !== "oysterun_storage_service_rebind" ||
    plan.version !== 1
  )
    throw new Error("Invalid reverse storage service binding");
  const snapshot = JSON.parse(readFileSync(plan.snapshot_path, "utf8"));
  const rendered = renderServiceDefinition(plan.bundle);
  if (
    snapshot.sha256 !== plan.source_sha256 ||
    rendered.sha256 !== plan.target_sha256
  )
    throw new Error("Reverse storage service integrity mismatch");
  restoreServiceDefinitionSnapshot({
    definitionPath: plan.definition_path,
    snapshot,
    rendered,
  });
  const stagedAuthority = join(root, "service-definition-authority.json");
  if (existsSync(stagedAuthority)) {
    const authority = JSON.parse(readFileSync(stagedAuthority, "utf8"));
    if (
      authority.service_definition_path !== plan.definition_path ||
      authority.service_label !== plan.service_label
    )
      throw new Error("Reverse service authority binding mismatch");
    writeAtomicJsonFile(stagedAuthority, {
      ...authority,
      service_definition_sha256: plan.source_sha256,
      storage_generation: "legacy",
    });
  }
}
