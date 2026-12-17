import { hostStoragePath, hostStackSiblingRoot } from "./storage-layout.mjs";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "fs";
import { basename, dirname, join, resolve } from "path";
import { getConfigDir, readDebugConfig } from "./config.mjs";

// Task-only lifecycle evidence. Keep this allowlist free of provider content.
export function appendTaskProviderLifecycleDiagnostic(kind, fields = {}) {
  try {
    if (readDebugConfig().debug_host_artifact_writes_enabled !== true) return;
    const context = {};
    for (const key of ["session_id", "message_id", "delivery_kind", "state",
      "source", "restored_page_authoritative", "error_code", "target_outcome",
      "callback_id", "trigger", "records_considered", "dispatched_ids",
      "discarded_message_ids", "generation", "failures"]) {
      if (fields[key] !== undefined) context[key] = fields[key];
    }
    appendHostRuntimeDiagnostic({ level: "debug", kind, context });
  } catch {
    // Diagnostics never change the delivery/control outcome.
  }
}
import { writeAtomicJsonFile } from "./atomic-file.mjs";

const HOST_RUNTIME_METADATA_FILE = "host-runtime.json";
const HOST_RUNTIME_DIAGNOSTICS_FILE = "host-runtime-diagnostics.jsonl";
const MAX_ERROR_MESSAGE_LENGTH = 800;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveHostRuntimeRunDir(configDir = getConfigDir()) {
  const stackRoot = hostStackSiblingRoot(configDir);
  return join(stackRoot || resolve(configDir), "run");
}

export function getHostRuntimeMetadataPath(configDir = getConfigDir()) {
  const run = resolveHostRuntimeRunDir(configDir);
  return run === join(resolve(configDir), "run") ? hostStoragePath(configDir, "run", HOST_RUNTIME_METADATA_FILE) : join(run, HOST_RUNTIME_METADATA_FILE);
}

export function getHostRuntimeDiagnosticsPath(configDir = getConfigDir()) {
  const run = resolveHostRuntimeRunDir(configDir);
  return run === join(resolve(configDir), "run") ? hostStoragePath(configDir, "run", HOST_RUNTIME_DIAGNOSTICS_FILE) : join(run, HOST_RUNTIME_DIAGNOSTICS_FILE);
}

function boundedString(value, maxLength = MAX_ERROR_MESSAGE_LENGTH) {
  const normalized = normalizeString(value);
  if (!normalized) return null;
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength)}...`
    : normalized;
}

export function serializeRuntimeError(err) {
  if (!err) return { name: "Error", message: "unknown error" };
  if (err instanceof Error) {
    return {
      name: boundedString(err.name, 120) || "Error",
      message: boundedString(err.message) || "unknown error",
      code: boundedString(err.code, 120),
    };
  }
  return {
    name: "NonError",
    message: boundedString(String(err)) || "unknown rejection",
    code: null,
  };
}

export function buildHostRuntimeMetadata({
  port,
  repoRoot,
  hostDir,
  stackName = null,
  launchLabel = null,
  packageVersion = null,
  nodeNpmIdentityDigest = null,
  nodeNpmLifecycleToolchain = null,
  startedAt = null,
} = {}) {
  const now = new Date().toISOString();
  const toolchain =
    nodeNpmLifecycleToolchain &&
    typeof nodeNpmLifecycleToolchain === "object" &&
    !Array.isArray(nodeNpmLifecycleToolchain)
      ? nodeNpmLifecycleToolchain
      : null;
  return {
    schema_version: 1,
    written_at: now,
    started_at: startedAt || now,
    pid: process.pid,
    ppid: process.ppid,
    port,
    repo_root: repoRoot || null,
    host_dir: hostDir || null,
    config_dir: getConfigDir(),
    stack_name: stackName || null,
    launch_label: launchLabel || null,
    node_version: process.version,
    package_version: packageVersion || null,
    node_npm_identity_digest:
      toolchain?.toolchain_identity_digest || nodeNpmIdentityDigest || null,
    node_npm_lifecycle_toolchain: toolchain
      ? {
          identity_path: toolchain.identity_path,
          node_path: toolchain.node_path,
          node_realpath: toolchain.node_realpath,
          node_version: toolchain.node_version,
          node_abi: toolchain.node_abi,
          npm_cli_path: toolchain.npm_cli_path,
          npm_cli_realpath: toolchain.npm_cli_realpath,
          npm_version: toolchain.npm_version,
          platform: toolchain.platform,
          architecture: toolchain.architecture,
          toolchain_identity_digest: toolchain.toolchain_identity_digest,
          package_prefix: toolchain.package_prefix,
          package_root: toolchain.package_root,
          package_manifest_path: toolchain.package_manifest_path,
          package_manifest_sha256: toolchain.package_manifest_sha256,
          active_host_identity: toolchain.active_host_identity,
        }
      : null,
    argv: process.argv,
    script_pid_origin_files_report_only: true,
    stale_script_pid_origin_cleanup_performed: false,
  };
}

export function writeHostRuntimeMetadata(options = {}) {
  const metadataPath = getHostRuntimeMetadataPath();
  mkdirSync(dirname(metadataPath), { recursive: true, mode: 0o700 });
  const metadata = buildHostRuntimeMetadata(options);
  writeAtomicJsonFile(metadataPath, metadata);
  return { path: metadataPath, metadata };
}

export function readHostRuntimeMetadata(configDir = getConfigDir()) {
  const metadataPath = getHostRuntimeMetadataPath(configDir);
  if (!existsSync(metadataPath)) return null;
  const parsed = JSON.parse(readFileSync(metadataPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid Host runtime metadata root object: ${metadataPath}`);
  }
  return parsed;
}

function buildScriptPidOriginReportOnlyStatus() {
  return {
    handling: "report_only",
    cleanup_or_rewrite_performed: false,
  };
}

export function readHostRuntimeMetadataStatus(configDir = getConfigDir()) {
  const metadataPath = getHostRuntimeMetadataPath(configDir);
  try {
    const metadata = readHostRuntimeMetadata(configDir);
    if (!metadata) {
      return {
        status: "unavailable",
        path: metadataPath,
        error: `Host runtime metadata file is missing: ${metadataPath}`,
        missing: true,
        script_pid_origin_artifacts: buildScriptPidOriginReportOnlyStatus(),
        secret_fields_redacted: true,
      };
    }
    return {
      status: "available",
      path: metadataPath,
      metadata,
      script_pid_origin_artifacts: buildScriptPidOriginReportOnlyStatus(),
      secret_fields_redacted: true,
    };
  } catch (err) {
    return {
      status: "unavailable",
      path: metadataPath,
      error: err.message,
      missing: false,
      script_pid_origin_artifacts: buildScriptPidOriginReportOnlyStatus(),
      secret_fields_redacted: true,
    };
  }
}

// P616: the file is closed after every write, so log retention could remove all of it
// at once. Each UTC day's records move to "<file>.<day>" on the first write of a later
// day; retention keeps those day files for 7 days within their own size cap.
export function rotateHostRuntimeDiagnostics(diagnosticPath, now = new Date()) {
  const stat = statSync(diagnosticPath, { throwIfNoEntry: false });
  if (!stat) return null;
  const fileDay = stat.mtime.toISOString().slice(0, 10);
  if (fileDay === now.toISOString().slice(0, 10)) return null;
  let target = `${diagnosticPath}.${fileDay}`;
  for (let index = 2; existsSync(target); index += 1) {
    target = `${diagnosticPath}.${fileDay}-${index}`;
  }
  try {
    renameSync(diagnosticPath, target);
  } catch (err) {
    // Another writer rotated it first.
    if (err?.code !== "ENOENT") throw err;
    return null;
  }
  return target;
}

export function appendHostRuntimeDiagnostic(payload = {}) {
  const diagnosticPath = getHostRuntimeDiagnosticsPath();
  try {
    mkdirSync(dirname(diagnosticPath), { recursive: true, mode: 0o700 });
    rotateHostRuntimeDiagnostics(diagnosticPath);
    appendFileSync(
      diagnosticPath,
      `${JSON.stringify({
        schema_version: 1,
        written_at: new Date().toISOString(),
        pid: process.pid,
        process_uptime_ms: Math.round(process.uptime() * 1000),
        raw_secret_material_exposed: false,
        ...payload,
      })}\n`,
      { encoding: "utf8", mode: 0o600 }
    );
    return { written: true, path: diagnosticPath };
  } catch (err) {
    console.warn(
      `[oysterun-host] Runtime diagnostic write failed: ${err.message}`
    );
    return { written: false, path: diagnosticPath, error: err.message };
  }
}
