import { withStorageLock, hostStorageLockPath } from "./storage-lock.mjs";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import {
  finalizeHostStorageServiceBinding,
  reverseHostStorageServiceBinding,
} from "./storage-service-binding.mjs";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { retainedHostPidState } from "./host-process-identity.mjs";
import {
  assertStorageRoot,
  hostStoragePath,
  resolveHostStorage,
} from "./storage-layout.mjs";
import {
  migrateHostStorage,
  planHostStorageMigration,
  rollbackHostStorage,
  storageMigrationFiles,
} from "./storage-migration.mjs";
import { createContinuityStorageRebinder } from "./storage-continuity.mjs";
import { verifyPersistedNodeNpmRuntimeIdentityAuthoritatively } from "./node-npm-runtime-identity.mjs";
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runReadOnly(command, args, env) {
  const result = spawnSync(command, args, {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Cannot prove canonical Host storage lifecycle binding");
  return result.stdout.trim();
}
// The canonical stack script owns the service label; a pre-check selects the
// Host by root, stack and port only and adopts the label the script derives.
function inspectCanonicalStorageTarget({
  root,
  stack,
  port,
  serviceLabel,
  deriveServiceLabel = false,
  env = process.env,
}) {
  root = assertStorageRoot(root);
  if (
    !stack ||
    (!serviceLabel && !deriveServiceLabel) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new Error("Exact Host lifecycle storage target is required");
  const childEnv = {
    ...env,
    OYSTERUN_STACK: stack,
    OYSTERUN_RELEASE_STACK: stack,
  };
  delete childEnv.OYSTERUN_CONFIG_DIR;
  delete childEnv.OYSTERUN_PORT;
  const output = runReadOnly(
    "/bin/bash",
    [
      "--noprofile",
      "--norc",
      "-eu",
      "-c",
      'source "$1"; parse_common_args --stack "$2"; configure_stack_runtime; printf "%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s" "$CONFIG_DIR" "$STACK_ROOT" "$HOST_PORT" "$HOST_LABEL" "$HOST_PID_FILE" "$RUN_DIR/host-runtime.json" "$MATRIX_DB_PATH"',
      "--",
      join(packageRoot, "tool_scripts/oysterun_service_common.sh"),
      stack,
    ],
    childEnv
  );
  const [
    configDir,
    stackRoot,
    selectedPort,
    label,
    pidFile,
    runtimePath,
    matrixPath,
  ] = output.split("\t");
  if (
    assertStorageRoot(configDir) !== root ||
    Number(selectedPort) !== port ||
    !label ||
    (!deriveServiceLabel && label !== serviceLabel) ||
    !stackRoot ||
    !pidFile ||
    !runtimePath ||
    !matrixPath
  )
    throw new Error(
      "Canonical Host storage target differs from lifecycle selection"
    );
  const identity = verifyPersistedNodeNpmRuntimeIdentityAuthoritatively({
    configDir: root,
    env: childEnv,
  });
  if (realpathSync(identity.node_path) !== realpathSync(process.execPath))
    throw new Error(
      "Host storage migration must use the persisted Node executable"
    );
  return {
    root,
    stack,
    port,
    service_label: label,
    stack_root: resolve(stackRoot),
    pid_file: resolve(pidFile),
    runtime_path: resolve(runtimePath),
    matrix_path: resolve(matrixPath),
    package_root: packageRoot,
  };
}
export function resolveStorageLifecycleBinding(options) {
  return inspectCanonicalStorageTarget({ ...options, deriveServiceLabel: false });
}
const storageBinding = (target) =>
  Object.fromEntries(
    [
      "root",
      "stack",
      "port",
      "service_label",
      "stack_root",
      "package_root",
    ].map((key) => [key, target[key]])
  );

export function assertStorageLifecycleQuiescent(
  root,
  binding,
  { env = process.env, spawn = spawnSync, pidState = retainedHostPidState } = {}
) {
  if (assertStorageRoot(root) !== binding.root)
    throw new Error("Storage lifecycle root changed");
  for (const path of [binding.pid_file, binding.runtime_path]) {
    if (!existsSync(path)) continue;
    let pid;
    let hostDir = binding.package_root ? join(binding.package_root, "host-service") : null;
    if (path === binding.pid_file)
      pid = Number(readFileSync(path, "utf8").trim());
    else {
      let runtime;
      try {
        runtime = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        throw new Error("Invalid retained Host runtime metadata");
      }
      if (
        assertStorageRoot(runtime.config_dir) !== root ||
        runtime.port !== binding.port ||
        (runtime.stack_name || "production") !== binding.stack
      )
        throw new Error(
          "Retained Host runtime belongs to another storage target"
        );
      pid = runtime.pid;
      hostDir = runtime.host_dir || hostDir;
    }
    if (!Number.isInteger(pid) || pid < 1)
      throw new Error("Invalid retained Host process identity");
    // P652: only a live process that is this Host blocks; a PID reused by another program means the Host stopped.
    if (pidState(pid, hostDir) === "host")
      throw new Error(
        "Host storage migration requires the selected Host to be stopped"
      );
  }
  const paths = new Set(
    storageMigrationFiles(root)
      .filter((file) => /\.sqlite(?:-wal|-shm)?$/.test(file))
      .map((file) => join(root, file))
  );
  for (const base of [
    hostStoragePath(root, "oysterun.sqlite"),
    hostStoragePath(root, "routec-tool-events.sqlite"),
    binding.matrix_path,
    join(dirname(binding.matrix_path), "homeserver.sqlite"),
    join(root, "cache/search/message-search.sqlite"),
  ])
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(base + suffix)) paths.add(base + suffix);
  for (const path of paths) {
    const result = spawn(
      process.platform === "linux" ? "/usr/bin/lsof" : "/usr/sbin/lsof",
      ["-t", "--", path],
      { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    if (
      result.error ||
      ![0, 1].includes(result.status) ||
      result.stdout.trim() ||
      result.stderr.trim()
    )
      throw new Error(
        "Host storage has an active or unprovable database holder"
      );
  }
}

function bindCommittedHostTarget(layout, binding, target, assertQuiescent) {
  assertQuiescent(binding.root, target);
  return withStorageLock(
    hostStorageLockPath(binding.root),
    () => {
      const current = resolveHostStorage(binding.root);
      if (current.generation !== layout.generation)
        throw new Error(
          "Host storage generation changed before runtime binding"
        );
      if (
        JSON.stringify(current.manifest.host_binding) !==
        JSON.stringify(binding)
      )
        writeAtomicJsonFile(join(binding.root, "state/storage-layout.json"), {
          ...current.manifest,
          host_binding: binding,
        });
      return resolveHostStorage(binding.root);
    }
  );
}

export function prepareLifecycleHostStorage(
  options,
  {
    inspect = resolveStorageLifecycleBinding,
    assertQuiescent = assertStorageLifecycleQuiescent,
    finalize = finalizeHostStorageServiceBinding,
  } = {}
) {
  const target = inspect(options);
  const binding = storageBinding(target);
  const current = resolveHostStorage(binding.root);
  // An already committed new installation has no legacy migration to resume.
  if (current.version === 2) {
    const journalPath = join(binding.root, "state/migrations/storage-v2.json");
    if (!existsSync(journalPath))
      return bindCommittedHostTarget(current, binding, target, assertQuiescent);
    const prior = JSON.parse(readFileSync(journalPath, "utf8"));
    if (
      prior.schema !== "oysterun_storage_migration" ||
      prior.version !== 1 ||
      prior.root !== binding.root ||
      prior.generation !== current.generation
    )
      throw new Error("Invalid committed storage migration journal");
    if (prior.phase === "committed" && prior.direction !== "reverse")
      return bindCommittedHostTarget(current, binding, target, assertQuiescent);
  }
  return migrateHostStorage(binding.root, {
    binding,
    assertQuiescent: (root) => assertQuiescent(root, target),
    rebind: createContinuityStorageRebinder(binding.root, binding),
    finalize: (context) => finalize({ ...context, binding, target }),
  });
}

// Update pre-check, run from the staged target package before the selected Host
// stops. The binding names the package root the target will be activated at,
// exactly as its first start will bind the migration.
export function precheckLifecycleHostStorage(
  { root, stack, port, activePackageRoot, pendingOperationId = null, env = process.env },
  { inspect = inspectCanonicalStorageTarget } = {}
) {
  if (!activePackageRoot)
    throw new Error("Storage migration pre-check requires the active package root");
  const binding = storageBinding({
    ...inspect({ root, stack, port, env, deriveServiceLabel: true }),
    package_root: resolve(activePackageRoot),
  });
  return planHostStorageMigration(binding.root, {
    binding,
    rebind: createContinuityStorageRebinder(binding.root, binding, {
      pendingOperationId,
    }),
  });
}

// Called by the paired recovery coordinator after the target has stopped and
// before exchanging the retained source package. Supported v2 sources keep the
// current generation; a verified v1 source receives the latest reverse copy.
export function reverseStorageForRetainedSource(
  options,
  {
    inspect = resolveStorageLifecycleBinding,
    assertQuiescent = assertStorageLifecycleQuiescent,
    reverseService,
  } = {}
) {
  const root = assertStorageRoot(options.root),
    current = resolveHostStorage(root);
  if (current.version === 1) return current;
  const sourceManifest = JSON.parse(
    readFileSync(join(options.sourcePackageRoot, "package.json"), "utf8")
  );
  const supported = sourceManifest.oysterun_storage_layout_version;
  if (supported === 2) {
    if (
      !existsSync(
        join(options.sourcePackageRoot, "host-service/storage-layout.mjs")
      )
    )
      throw new Error("Retained source storage capability is incomplete");
    return current;
  }
  if (supported !== undefined && supported !== 1)
    throw new Error("Retained source declares an unsupported storage layout");
  const target = inspect(options);
  const journalPath = join(root, "state/migrations/storage-v2.json");
  if (!existsSync(journalPath))
    throw new Error(
      "Retained v1 source requires a reversible storage migration receipt"
    );
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  const binding = journal.binding;
  if (
    binding.root !== root ||
    binding.stack !== target.stack ||
    binding.port !== target.port ||
    binding.service_label !== target.service_label ||
    binding.package_root !== target.package_root
  )
    throw new Error(
      "Storage rollback does not belong to this retained Host/package"
    );
  return rollbackHostStorage(root, {
    binding,
    assertQuiescent: () => assertQuiescent(root, target),
    rebind: createContinuityStorageRebinder(root, binding),
    finalizeReverse: reverseService || reverseHostStorageServiceBinding,
  });
}
