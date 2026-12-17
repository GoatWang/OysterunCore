import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const STORAGE_LAYOUT_SCHEMA = "oysterun_host_storage_layout";
export const STORAGE_LAYOUT_VERSION = 2;
export const STORAGE_MANIFEST = "state/storage-layout.json";
export const STORAGE_JOURNAL = "state/migrations/storage-v2.json";
export const STORAGE_PROGRESS = "state/migrations/storage-v2.progress.jsonl";

// Only Host-owned families belong here. AgentFolder, overrides, installed
// compatibility loaders and unclassified historical files keep their owners.
export const HOST_STORAGE_FAMILIES = Object.freeze({
  "config.json": "config/host.json",
  "cloud_identity.json": "credentials/cloud_identity.json",
  "service-control-token.json": "credentials/service-control-token.json",
  "cli-profiles.json": "credentials/cli-profiles.json",
  "voice_input.local.json": "credentials/voice_input.local.json",
  "config.debug.json": "config/debug.json",
  "config.dev.json": "credentials/dashboard.dev.json",
  "params.json": "config/provider-params.json",
  "apns.local.json": "config/apns.json",
  "apns.devices.json": "credentials/apns.devices.json",
  "session-notification-settings.json":
    "config/session-notification-settings.json",
  "oysterun.sqlite": "data/oysterun.sqlite",
  "routec-tool-events.sqlite": "data/routec-tool-events.sqlite",
  "session-history.json": "data/sessions/session-history.json",
  "session-tags.json": "data/sessions/session-tags.json",
  "session-tag-labels.json": "data/sessions/session-tag-labels.json",
  "routec-matrix-bindings.json": "data/sessions/routec-matrix-bindings.json",
  "desired-open-sessions.json": "state/sessions/desired-open-sessions.json",
  "restart-restore-state.json": "state/lifecycle/restart-restore-state.json",
  "restart-login-gate.json": "state/lifecycle/restart-login-gate.json",
  "update-operation-state.json": "state/lifecycle/update-operation-state.json",
  "update-noticed-version.json": "state/updates/update-noticed-version.json",
  "session_loop_lifecycle.json": "state/loops/session_loop_lifecycle.json",
  "node-npm-runtime-identity.json":
    "state/installation/node-npm-runtime-identity.json",
  "service-definition-authority.json":
    "state/installation/service-definition-authority.json",
  "telegram-media-transactions.json":
    "state/telegram/telegram-media-transactions.json",
  "connectivity/transport-usage-circuits.json":
    "state/connectivity/transport-usage-circuits.json",
  "connectivity/transport-usage-circuits.json.failsafe":
    "state/connectivity/transport-usage-circuits.json.failsafe",
  "matrix/homeserver.sqlite": "data/matrix/homeserver.sqlite",
  "matrix/homeserver.db": "data/matrix/homeserver.db",
  "matrix/homeserver.db.delta.jsonl": "data/matrix/homeserver.db.delta.jsonl",
  "matrix/homeserver.sqlite.migration-proof.json":
    "state/matrix/homeserver.sqlite.migration-proof.json",
  "matrix/homeserver.sqlite.stream-seq-conflicts.json":
    "state/matrix/homeserver.sqlite.stream-seq-conflicts.json",
  "matrix/homeserver.sqlite.stream-seq-repair.json":
    "state/matrix/homeserver.sqlite.stream-seq-repair.json",
  "matrix/homeserver.sqlite.migration.lock":
    "runtime/locks/homeserver.sqlite.migration.lock",
  "matrix/recovery": "state/matrix/recovery",
  "matrix/media": "data/matrix/media",
  transcripts: "data/transcripts",
  uploads: "data/uploads",
  tool_event_details: "data/tool_event_details",
  "apns-runtime-observability.jsonl":
    "logs/diagnostics/apns-runtime-observability.jsonl",
  "oysterun-matrix-artifacts": "logs/diagnostics/matrix",
  "telemetry/daily-usage.json": "state/telemetry/daily-usage.json",
  "run/host-runtime.json": "runtime/host-runtime.json",
  "run/host-runtime-diagnostics.jsonl":
    "logs/diagnostics/host-runtime-diagnostics.jsonl",
  "run/stack_readiness.json": "runtime/stack_readiness.json",
  "run/stack_dashboard_credentials.json":
    "state/installation/stack_dashboard_credentials.json",
  "run/legacy-routec-spike0-synapse-cleanup.json":
    "state/legacy/legacy-routec-spike0-synapse-cleanup.json",
  "frp/frpc.toml": "credentials/connectivity/frpc.toml",
  "legacy-routec-runtime-env-quarantine": "state/legacy/runtime-env-quarantine",
  "routec-runtime-env.sh": "state/legacy/routec-runtime-env.sh",
  "routec-runtime-env.json": "state/legacy/routec-runtime-env.json",
  "default-agent-config.json": "state/legacy/default-agent-config.json",
  "agent-registry.json": "state/legacy/agent-registry.json",
  "deprovision-confirmation.json":
    "credentials/cloud/deprovision-confirmation.json",
  "deprovision-recovery.json": "credentials/cloud/deprovision-recovery.json",
});
const DIRECTORY_FAMILIES = new Set([
  "matrix/recovery",
  "matrix/media",
  "transcripts",
  "uploads",
  "tool_event_details",
  "oysterun-matrix-artifacts",
  "legacy-routec-runtime-env-quarantine",
]);

export const HOST_STORAGE_PATH_REJECTED = "OYSTERUN_HOST_STORAGE_PATH_REJECTED";

// `name` is the path relative to the Host root, so the rejection is readable
// in existing error flows without exposing file contents.
function storagePathRejected(message, name) {
  return Object.assign(new Error(name ? `${message}: ${name}` : message), {
    code: HOST_STORAGE_PATH_REJECTED,
    storage_path: name || null,
  });
}

export function describeHostStoragePathRejection(error) {
  return `Oysterun cannot use its Host storage. ${error.message}. Replace it with a regular file or folder owned by this user, then restart Oysterun.`;
}

export function assertStoragePath(path, { directory = false, name = null } = {}) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (
    stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() : !stat.isFile())
  ) {
    throw storagePathRejected("Host storage path has an unsupported type", name);
  }
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw storagePathRejected("Host storage path belongs to another user", name);
  }
}

export function assertStorageRoot(root) {
  let selected = resolve(root);
  // macOS advertises /var in os.tmpdir(), while the OS owns its /private/var
  // alias. Resolve these fixed platform aliases before binding a manifest;
  // user-controlled symlinks remain rejected.
  if (process.platform === "darwin") {
    if (selected.startsWith("/var/")) selected = "/private" + selected;
    if (selected.startsWith("/tmp/")) selected = "/private" + selected;
  }
  assertStoragePath(selected, { directory: true });
  let existing = selected;
  while (!existsSync(existing) && dirname(existing) !== existing)
    existing = dirname(existing);
  if (realpathSync(existing) !== existing) {
    throw new Error("Host storage root must be a canonical path");
  }
  return selected;
}

// The single lifecycle receipt family. A receipt's name is built from its
// operation identity (continuityReceiptPath), so only these names are
// receipts; any other continuity-* file is unparsed lifecycle history.
const LIFECYCLE_RECEIPT =
  /^continuity-([a-zA-Z0-9-]+)\.json(?:\.(restore|user-path|probe))?$/;
export function lifecycleReceiptName(name) {
  const match = LIFECYCLE_RECEIPT.exec(name);
  return match ? { operationId: match[1], kind: match[2] || "receipt" } : null;
}
// Legacy operation_logs/ files the coordinator rebinds during migration.
export function rebindableLifecycleReceipt(legacy) {
  if (!legacy.startsWith("operation_logs/")) return null;
  const receipt = lifecycleReceiptName(legacy.slice("operation_logs/".length));
  return receipt && receipt.kind !== "probe" ? receipt : null;
}
// Other continuity-* files are copied byte-for-byte and never rebound.
export function unparsedLifecycleHistory(legacy) {
  if (!/^operation_logs\/continuity-[^/]*$/.test(legacy)) return false;
  return !lifecycleReceiptName(legacy.slice("operation_logs/".length));
}

export function storageRelativePath(legacy) {
  if (
    typeof legacy !== "string" ||
    !legacy ||
    isAbsolute(legacy) ||
    legacy.split(/[\\/]/).some((p) => p === ".." || p === ".")
  ) {
    throw new Error("Host storage family must be a relative path");
  }
  if (HOST_STORAGE_FAMILIES[legacy]) return HOST_STORAGE_FAMILIES[legacy];
  for (const [old, next] of Object.entries(HOST_STORAGE_FAMILIES)) {
    if (DIRECTORY_FAMILIES.has(old) && legacy.startsWith(`${old}/`))
      return next + legacy.slice(old.length);
    if (
      old.endsWith(".sqlite") &&
      ["-wal", "-shm"].some((suffix) => legacy === old + suffix)
    )
      return next + legacy.slice(old.length);
  }
  if (/^run\/oysterun-(?:host|backend)(?:-[\w.-]+)?\.pid$/.test(legacy))
    return legacy.replace("run/", "runtime/pids/");
  if (/^run\/oysterun-host(?:-[\w.-]+)?\.origin\.tsv$/.test(legacy))
    return legacy.replace("run/", "runtime/");
  if (
    legacy.startsWith("operation_logs/") &&
    lifecycleReceiptName(legacy.slice("operation_logs/".length))?.kind ===
      "probe"
  )
    return legacy
      .replace("operation_logs/", "credentials/lifecycle/")
      .replace(".json.probe", ".probe");
  if (
    rebindableLifecycleReceipt(legacy) ||
    unparsedLifecycleHistory(legacy) ||
    /^operation_logs\/(?:oysterun-update-[\w.-]+-(?:preparation|source-service-bundle)|oysterun-recovery-(?:completed-restart|automatic-closeout)-[\w.-]+)\.json$/.test(
      legacy
    )
  )
    return legacy.replace("operation_logs/", "state/lifecycle/operations/");
  if (
    /^operation_logs\/(?:lifecycle-[\w.-]+\.jsonl|oysterun-[\w.-]+\.log|host-restart-restore-[\w.-]+\.log)$/.test(
      legacy
    )
  )
    return legacy.replace("operation_logs/", "logs/operations/");
  if (
    /^operation_logs\/(?:provider_model_refresh|claude-acp-jsonrpc-trace|claude-acp-raw-events|routec-viewport-geometry-diagnostics)\.jsonl$/.test(
      legacy
    )
  )
    return legacy.replace("operation_logs/", "logs/diagnostics/");
  if (/^telemetry\/daily-usage-v2\.json(?:\.corrupt\.\d+)?$/.test(legacy))
    return "state/" + legacy;
  if (/^frp\/[^/]+\/frpc$/.test(legacy)) return "cache/" + legacy;
  if (/^frp\/\.download-[^/]+(?:\/.*)?$/.test(legacy))
    return "runtime/tmp/" + legacy;
  return legacy;
}

export function resolveHostStorage(root, { layout } = {}) {
  const requestedRoot = resolve(root);
  root = assertStorageRoot(root);
  const manifestPath = join(root, STORAGE_MANIFEST);
  assertStoragePath(join(root, "state"), { directory: true });
  assertStoragePath(manifestPath);
  let manifest = null;
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      throw new Error("Invalid Host storage manifest");
    }
    if (
      manifest.schema !== STORAGE_LAYOUT_SCHEMA ||
      manifest.version !== STORAGE_LAYOUT_VERSION ||
      manifest.root !== root ||
      manifest.commit_state !== "committed" ||
      !manifest.binding ||
      typeof manifest.binding !== "object" ||
      Array.isArray(manifest.binding) ||
      typeof manifest.generation !== "string" ||
      !manifest.generation ||
      !manifest.paths ||
      Object.keys(manifest.paths).length !==
        Object.keys(HOST_STORAGE_FAMILIES).length ||
      Object.entries(HOST_STORAGE_FAMILIES).some(
        ([key, value]) => manifest.paths[key] !== value
      )
    ) {
      throw new Error("Invalid or unsupported Host storage manifest");
    }
  }
  const version = manifest ? 2 : 1;
  if (layout !== undefined && layout !== version)
    throw new Error("Host storage generation mismatch");
  return Object.freeze({
    root,
    version,
    generation: manifest?.generation || "legacy",
    manifest,
    path(legacy, { override, directory = false } = {}) {
      if (override !== undefined && override !== null && override !== "")
        return resolve(override);
      const destination = join(
        root,
        version === 2 ? storageRelativePath(legacy) : legacy
      );
      const tail = relative(root, destination);
      if (tail === ".." || tail.startsWith(".." + sep))
        throw new Error("Host storage path escapes root");
      let parent = dirname(destination);
      while (parent !== root) {
        assertStoragePath(parent, { directory: true, name: relative(root, parent) });
        parent = dirname(parent);
      }
      assertStoragePath(destination, {
        directory: directory || DIRECTORY_FAMILIES.has(legacy),
        name: tail,
      });
      return requestedRoot === root ? destination : join(requestedRoot, tail);
    },
  });
}

export function hostStoragePath(root, ...parts) {
  return resolveHostStorage(root).path(parts.join("/"));
}

export function resolveCliProfilePath(env = process.env, home = homedir()) {
  if (
    typeof env.OYSTERUN_CLI_PROFILE_PATH === "string" &&
    env.OYSTERUN_CLI_PROFILE_PATH.trim()
  ) {
    const path = resolve(env.OYSTERUN_CLI_PROFILE_PATH.trim());
    assertStoragePath(path);
    return path;
  }
  return hostStoragePath(join(home, ".oysterun"), "cli-profiles.json");
}

export function hostStorageArea(root, area) {
  const areas = {
    providerUpdates: ["provider-updates", "state/updates/providers"],
    operations: ["operation_logs", "logs/operations"],
    lifecycle: ["operation_logs", "state/lifecycle/operations"],
    diagnostics: ["operation_logs", "logs/diagnostics"],
    runtime: ["run", "runtime"],
    pids: ["run", "runtime/pids"],
  };
  if (!Object.hasOwn(areas, area)) throw new Error("Unknown Host storage area");
  const layout = resolveHostStorage(root);
  return layout.path(areas[area][layout.version === 2 ? 1 : 0], {
    directory: true,
  });
}

// Canonical stack scripts inject this binding. A basename alone grants no new
// sibling ownership; the conventional historical stack geometry is retained.
export function hostStackSiblingRoot(configDir, env = process.env) {
  const root = resolve(configDir);
  if (
    env.OYSTERUN_ROUTEC_STACK_ROOT &&
    env.OYSTERUN_ROUTEC_STACK_NAME &&
    env.OYSTERUN_ROUTEC_STACK_NAME !== "production"
  ) {
    const stackRoot = resolve(env.OYSTERUN_ROUTEC_STACK_ROOT);
    if (root !== join(stackRoot, "host"))
      throw new Error(
        "Host stack root does not bind the selected config directory"
      );
    return stackRoot;
  }
  if (
    root.endsWith("/host") &&
    dirname(dirname(root)).endsWith("/.oysterun-stacks")
  )
    return dirname(root);
  const layout = resolveHostStorage(configDir);
  const stackRoot =
    layout.manifest?.host_binding?.stack_root ??
    layout.manifest?.binding?.stack_root;
  if (stackRoot !== undefined) {
    if (resolve(stackRoot) === root) return null;
    if (root !== join(resolve(stackRoot), "host"))
      throw new Error("Manifest stack root does not bind the selected Host");
    return resolve(stackRoot);
  }
  return null;
}

export function legacyStorageRelativePath(active) {
  for (const [old, next] of Object.entries(HOST_STORAGE_FAMILIES)) {
    if (
      active === next ||
      (DIRECTORY_FAMILIES.has(old) && active.startsWith(next + "/")) ||
      (old.endsWith(".sqlite") &&
        ["-wal", "-shm"].some((suffix) => active === next + suffix))
    )
      return old + active.slice(next.length);
  }
  const candidates = [];
  for (const prefix of [
    "state/lifecycle/operations/",
    "logs/operations/",
    "logs/diagnostics/",
  ])
    if (active.startsWith(prefix))
      candidates.push("operation_logs/" + active.slice(prefix.length));
  if (/^credentials\/lifecycle\/continuity-[a-zA-Z0-9-]+\.probe$/.test(active))
    candidates.push(
      active
        .replace("credentials/lifecycle/", "operation_logs/")
        .replace(".probe", ".json.probe")
    );
  if (active.startsWith("runtime/pids/"))
    candidates.push(active.replace("runtime/pids/", "run/"));
  if (active.startsWith("runtime/"))
    candidates.push(active.replace("runtime/", "run/"));
  if (/^state\/telemetry\/daily-usage-v2\.json(?:\.corrupt\.\d+)?$/.test(active))
    candidates.push(active.slice("state/".length));
  if (active.startsWith("cache/frp/"))
    candidates.push(active.slice("cache/".length));
  if (active.startsWith("runtime/tmp/frp/"))
    candidates.push(active.slice("runtime/tmp/".length));
  return (
    candidates.find((candidate) => storageRelativePath(candidate) === active) ||
    active
  );
}

// In-flight layout-aware lifecycle runners can retain a pre-commit receipt
// reference. Resolve that logical family through the manifest, never through
// whether one of two copies happens to exist.
export function resolveLifecycleStorageReference(reference) {
  const path = resolve(reference);
  const marker = "/operation_logs/";
  const index = path.lastIndexOf(marker);
  if (index < 1) return path;
  const root = path.slice(0, index),
    legacy = path.slice(index + 1);
  if (storageRelativePath(legacy) === legacy) return path;
  return hostStoragePath(root, legacy);
}
