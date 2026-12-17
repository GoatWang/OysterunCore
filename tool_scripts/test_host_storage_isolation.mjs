#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ARTIFACT_SCHEMA = "oysterun.test_host_artifact.v1";
const RECEIPT_SCHEMA = "oysterun.test_host_storage_isolation_receipt.v1";
const SECRET_KEY = /token|password|secret|private_key|cookie|authorization/i;
const RESERVED_PORTS = new Set([8802]);

function requiredString(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required`);
  return value.trim();
}

function absolute(value, label) {
  const path = requiredString(value, label);
  if (!isAbsolute(path)) throw new Error(`${label} must be absolute`);
  return resolve(path);
}

function isWithin(path, root) {
  const suffix = relative(root, path);
  return suffix === "" || (!suffix.startsWith("..") && !isAbsolute(suffix));
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function assertNoSecrets(value, path = "artifact") {
  if (Array.isArray(value)) return value.forEach((entry, index) => assertNoSecrets(entry, `${path}[${index}]`));
  if (!value || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) throw new Error(`secret-bearing field is forbidden: ${path}.${key}`);
    assertNoSecrets(entry, `${path}.${key}`);
  }
}

function requirePathArray(value, label) {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label} must be a non-empty array`);
  return value.map((entry, index) => absolute(entry, `${label}[${index}]`));
}

export function validateTestHostStorageIsolation(artifact) {
  if (artifact?.schema !== ARTIFACT_SCHEMA) throw new Error(`artifact schema must equal ${ARTIFACT_SCHEMA}`);
  assertNoSecrets(artifact);
  const taskRef = requiredString(artifact.task_ref, "task_ref");
  const kind = requiredString(artifact.host_kind, "host_kind");
  if (!new Set(["disposable_local", "provider_vm"]).has(kind)) throw new Error("host_kind is unsupported");
  const stack = requiredString(artifact.stack, "stack");
  if (!Number.isInteger(artifact.port) || artifact.port < 1 || artifact.port > 65535) throw new Error("port is invalid");
  const taskRoot = absolute(artifact.task_root, "task_root");
  const protectedRoots = requirePathArray(artifact.protected_roots, "protected_roots");
  const ownedPaths = {
    root_dir: absolute(artifact.root_dir, "root_dir"),
    host_dir: absolute(artifact.host_dir, "host_dir"),
    config_dir: absolute(artifact.config_dir, "config_dir"),
    host_folder: absolute(artifact.host_folder, "host_folder"),
    matrix_db: absolute(artifact.matrix_db, "matrix_db"),
    transcript_db: absolute(artifact.transcript_db, "transcript_db"),
    runtime_dir: absolute(artifact.runtime_dir, "runtime_dir"),
    log_dir: absolute(artifact.log_dir, "log_dir"),
    cloud_identity: absolute(artifact.cloud_identity, "cloud_identity"),
    browser_root: absolute(artifact.browser_root, "browser_root"),
    start_folder: absolute(artifact.start_folder, "start_folder"),
    provider_cwd: absolute(artifact.provider_cwd, "provider_cwd"),
  };
  const agentFolders = requirePathArray(artifact.agent_folders, "agent_folders");
  const savedReferences = Array.isArray(artifact.saved_references) ? artifact.saved_references.map((entry, index) => absolute(entry, `saved_references[${index}]`)) : [];
  const allPaths = [...Object.values(ownedPaths), ...agentFolders, ...savedReferences];
  for (const path of allPaths) {
    for (const protectedRoot of protectedRoots) if (isWithin(path, protectedRoot)) throw new Error(`effective path reaches protected root: ${path}`);
  }
  if (RESERVED_PORTS.has(artifact.port)) throw new Error("disposable Host port is reserved for production");
  for (const path of allPaths) if (!isWithin(path, taskRoot)) throw new Error(`disposable Host path escapes task_root: ${path}`);
  const settings = artifact.process_launch_settings;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("process_launch_settings is required");
  const expectedSettings = {
    OYSTERUN_STACK: stack,
    OYSTERUN_PORT: String(artifact.port),
    OYSTERUN_CONFIG_DIR: ownedPaths.config_dir,
    OYSTERUN_REPO_ROOT: ownedPaths.root_dir,
  };
  for (const [key, expected] of Object.entries(expectedSettings)) {
    if (settings[key] !== expected) throw new Error(`effective ${key} does not match the artifact record`);
  }
  const executable = absolute(artifact.executable, "executable");
  const wrappers = requirePathArray(artifact.wrappers, "wrappers");
  const receipt = {
    schema: RECEIPT_SCHEMA,
    ok: true,
    task_ref: taskRef,
    host_kind: kind,
    stack,
    port: artifact.port,
    artifact_sha256: sha256(JSON.stringify(artifact)),
    effective: { ...ownedPaths, agent_folders: agentFolders, saved_references: savedReferences, executable, wrappers, process_launch_settings: expectedSettings },
    protected_root_reachable: false,
    production_8802_target: false,
  };
  return receipt;
}

function parse(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || !value) throw new Error("usage: test_host_storage_isolation.mjs --artifact <json> --receipt <json>");
    options[key.slice(2)] = value;
  }
  return options;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parse(process.argv.slice(2));
    const artifactPath = absolute(options.artifact, "--artifact");
    const receiptPath = absolute(options.receipt, "--receipt");
    const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
    const receipt = validateTestHostStorageIsolation(artifact);
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`test-host-storage-isolation: ${error.message}\n`);
    process.exitCode = 1;
  }
}
