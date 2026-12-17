#!/usr/bin/env node

import { writeAtomicJsonFile } from "../host-service/atomic-file.mjs";
import { managedConnectorPaths } from "../host-service/frp-agent.mjs";
import { hostStoragePath } from "../host-service/storage-layout.mjs";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function required(value, label) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new Error(`${label} is required`);
  return normalized;
}

function parseArgs(argv) {
  const args = [...argv];
  const command = args.shift() || "";
  const options = {};
  while (args.length > 0) {
    const token = args.shift();
    if (!token.startsWith("--")) throw new Error(`Unexpected argument: ${token}`);
    const value = args.shift();
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${token}`);
    }
    options[token.slice(2).replaceAll("-", "_")] = value;
  }
  return { command, options };
}

function digest(value) {
  return createHash("sha256").update(required(value, "digest input")).digest("hex");
}

function optionalDigest(value) {
  return typeof value === "string" && value.trim() ? digest(value) : null;
}

function managedHostname(endpoint, expectedDomain) {
  const parsed = new URL(required(endpoint, "managed endpoint"));
  const domain = required(expectedDomain, "--managed-domain").toLowerCase();
  if (parsed.protocol !== "https:") {
    throw new Error("managed endpoint must use HTTPS");
  }
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]{2,}$/u.test(domain)) {
    throw new Error("managed domain is invalid");
  }
  if (!new RegExp(`^h-[a-z0-9]{16}\\.${domain.replaceAll(".", "\\.")}$`, "u").test(parsed.hostname)) {
    throw new Error("managed endpoint is outside the exact task domain");
  }
  return parsed.hostname;
}

async function requestJson(
  url,
  { method = "POST", token, body = null, allowNotFound = false },
  fetchImpl = globalThis.fetch
) {
  const normalizedToken = typeof token === "string" ? token.trim() : "";
  const response = await fetchImpl(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(normalizedToken
        ? { Authorization: `Bearer ${normalizedToken}` }
        : {}),
      "Content-Type": "application/json",
    },
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  });
  if (allowNotFound && response.status === 404) return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      typeof payload?.detail === "string" ? payload.detail : `HTTP ${response.status}`;
    throw new Error(`Cloud deprovision request failed: ${detail}`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Cloud deprovision response must be an object");
  }
  return payload;
}

function assertBinding(payload, binding, label) {
  for (const [key, expected] of Object.entries(binding)) {
    if ((payload[key] ?? null) !== (expected ?? null)) {
      throw new Error(`${label} drifted at ${key}`);
    }
  }
}

function writeRecoveryJournal(path, payload) {
  writeAtomicJsonFile(path, payload);
}

function readRecoveryJournal(path) {
  if (!existsSync(path)) return null;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 ||
      (process.getuid && stat.uid !== process.getuid())) throw new Error("Remote recovery journal must be an owned mode600 regular file");
  let payload;
  try { payload = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Remote recovery journal JSON is invalid"); }
  if (payload?.schema_version !== "oysterun.remote_deprovision_recovery.v1") {
    throw new Error("remote deprovision recovery journal schema is invalid");
  }
  return payload;
}

// P369 requirement 9 (P368 RCA): the Host starts FRPC from its binary cache
// with its credentials config (managedConnectorPaths), not from the config
// folder; match exactly those two paths.
function managedConnectorPids(configDir, { procRoot = "/proc" } = {}) {
  if (!existsSync(procRoot)) return [];
  const { configPath, binaryPath } = managedConnectorPaths(configDir);
  const expectedUid = typeof process.getuid === "function" ? process.getuid() : null;
  const matches = [];
  for (const entry of readdirSync(procRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/u.test(entry.name)) continue;
    const procDir = join(procRoot, entry.name);
    try {
      if (expectedUid !== null && statSync(procDir).uid !== expectedUid) continue;
      const args = readFileSync(join(procDir, "cmdline"))
        .toString("utf8")
        .split("\0")
        .filter(Boolean);
      if (
        args.length >= 3 &&
        resolve(args[0]) === binaryPath &&
        args[1] === "-c" &&
        resolve(args[2]) === configPath
      ) {
        matches.push(Number(entry.name));
      }
    } catch {
      // A process may exit while /proc is being inspected.
    }
  }
  return matches;
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}

async function stopManagedConnector(configDir, { findPids = managedConnectorPids } = {}) {
  const pids = findPids(configDir);
  if (pids.length > 1) {
    throw new Error("deprovision found multiple exact managed connector processes");
  }
  if (pids.length === 0) {
    return { status: "not_found", stopped_pid_count: 0 };
  }
  const pid = pids[0];
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 5_000;
  while (processExists(pid) && Date.now() < deadline) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  if (processExists(pid)) {
    process.kill(pid, "SIGKILL");
  }
  const killDeadline = Date.now() + 2_000;
  while (processExists(pid) && Date.now() < killDeadline) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  if (processExists(pid)) {
    throw new Error("managed connector did not stop after deprovision");
  }
  return { status: "stopped", stopped_pid_count: 1, pid };
}

// The Cloud registration is already retired here. For a Host that owns a
// Managed route, only a stopped Connector proves the Managed URL no longer
// reaches this Host; "not found" is recorded and never reported as success.
// A Host without a Managed route has no Connector to stop, so "not found" is
// its expected result.
async function stopConnectorAfterRetirement(stopConnectorImpl, configDir, routeHostname) {
  const stop = await stopConnectorImpl(configDir);
  if (stop?.status === "stopped") return "stopped";
  if (!routeHostname && stop?.status === "not_found") return "not_found";
  const { configPath, binaryPath } = managedConnectorPaths(configDir);
  throw new Error(
    `Cloud registration retired, but the managed connector was not found (${binaryPath} -c ${configPath}); connector_stop=${stop?.status || "unknown"}; not reporting success`
  );
}

async function runRemoteWorkflow(
  command,
  options,
  {
    configModule = null,
    fetchImpl = globalThis.fetch,
    stopConnectorImpl = stopManagedConnector,
  } = {}
) {
  if (!new Set(["plan", "deprovision"]).has(command)) {
    throw new Error(`Unknown command: ${command}`);
  }
  const configDir = resolve(required(options.config_dir, "--config-dir"));
  const taskRef = required(options.task_ref, "--task-ref");
  const providerVmId = required(options.provider_vm_id, "--provider-vm-id");
  const expectedDomain = typeof options.managed_domain === "string"
    ? options.managed_domain.trim()
    : "";
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const hostConfig =
    configModule || (await import("../host-service/config.mjs"));
  const runtimeConfig = hostConfig.readConfig();
  const identity = hostConfig.readCloudIdentity();
  const hostId = required(identity.host_id || identity.device_id, "registered Host identity");
  const hostCredential = required(
    identity.host_credential || identity.device_token,
    "registered Host credential"
  );
  const stage = hostConfig.resolveCloudBackendStage(runtimeConfig);
  const backendUrl = hostConfig.resolveCloudBackendUrl(runtimeConfig);
  const recoveryPath = hostStoragePath(configDir, "deprovision-recovery.json");
  const recovery = readRecoveryJournal(recoveryPath);
  const currentRoute = recovery ? null : await requestJson(
    hostConfig.buildCloudApiUrl(
      backendUrl,
      "/api/connectivity/host/route",
      stage
    ),
    { method: "GET", token: hostCredential, allowNotFound: true },
    fetchImpl
  );
  const hostname = recovery
    ? recovery.managed_hostname ?? null
    : currentRoute
      ? managedHostname(
          currentRoute.managed_endpoint || runtimeConfig.managed_endpoint,
          required(expectedDomain, "--managed-domain")
        )
      : null;
  const recoveryBinding = {
    cloud_authority: stage,
    host_id: hostId,
    managed_hostname: hostname,
    task_ref: taskRef,
    resource_kind: "provider_vm",
    provider_vm_id: providerVmId,
  };
  if (recovery) {
    assertBinding(recovery, recoveryBinding, "remote recovery journal");
    if (recovery.status === "terminal_result") {
      const result = recovery.result;
      assertBinding(
        result,
        {
          ...recoveryBinding,
          route_id: result?.route_id ?? null,
          binding_digest: required(
            result?.binding_digest,
            "recovery result binding_digest"
          ),
        },
        "remote recovery result"
      );
      hostConfig.writeConfig({
        managed_tunnel_enabled: false,
        managed_tunnel_status: "deprovisioned",
        tunnel_provider: "none",
      });
      if (identity.cloud_registration_state !== "deprovisioned") {
        hostConfig.markCloudIdentityDeprovisioned({ expectedHostId: hostId });
      }
      const connectorStop = await stopConnectorAfterRetirement(stopConnectorImpl, configDir, hostname);
      rmSync(recoveryPath, { force: true });
      return { ...result, connector_stop: connectorStop };
    }
    if (recovery.status !== "plan_ready") {
      throw new Error("remote deprovision recovery journal status is invalid");
    }
  }
  // P369 requirement 8: Cloud receives the unified Host self-retirement request
  // (Host credential + exact route binding). The team's VM identity
  // (task_ref, provider_vm_id) stays in this tool and its receipt only.
  const cloudBinding = {
    cloud_authority: stage,
    host_id: hostId,
    managed_hostname: hostname,
    task_ref: null,
    resource_kind: null,
    provider_vm_id: null,
  };
  const route = recovery?.plan || currentRoute;
  const plan = recovery?.plan ||
    (await requestJson(
      hostConfig.buildCloudApiUrl(
        backendUrl,
        "/api/deprovision/self/plan",
        stage
      ),
      {
        token: hostCredential,
        body: {
          expected_route_id: route?.route_id || null,
          expected_managed_hostname: hostname,
        },
      },
      fetchImpl
    ));
  if (plan.schema_version !== "oysterun.host_deprovision_plan.v2") {
    throw new Error("Cloud returned an unexpected deprovision plan schema");
  }
  const binding = { ...cloudBinding, route_id: route?.route_id || null };
  assertBinding(plan, binding, "Cloud deprovision plan");
  for (const key of [
    "plan_id",
    "binding_digest",
    "confirmation_token",
    "expires_at",
  ]) {
    required(plan[key], `plan.${key}`);
  }
  if (recovery === null) {
    writeRecoveryJournal(recoveryPath, {
      schema_version: "oysterun.remote_deprovision_recovery.v1",
      status: "plan_ready",
      ...recoveryBinding,
      plan,
    });
  }
  if (command === "plan") {
    rmSync(recoveryPath, { force: true });
    return {
      schema_version: "oysterun.host_deprovision_plan_redacted.v2",
      status: "deprovision_plan_ready",
      cloud_authority: stage,
      task_ref: taskRef,
      resource_kind: "provider_vm",
      provider_vm_id: providerVmId,
      host_id_sha256: digest(plan.host_id),
      route_id_sha256: optionalDigest(plan.route_id),
      managed_hostname_sha256: optionalDigest(plan.managed_hostname),
      binding_digest: plan.binding_digest,
      actor_kind: plan.actor_kind,
      expires_at: plan.expires_at,
      confirmation_token_redacted: true,
    };
  }
  const result = await requestJson(
    hostConfig.buildCloudApiUrl(
      backendUrl,
      "/api/deprovision/self/confirm",
      stage
    ),
    {
      token: hostCredential,
      body: {
        plan_id: plan.plan_id,
        cloud_authority: plan.cloud_authority,
        host_id: plan.host_id,
        route_id: plan.route_id,
        managed_hostname: plan.managed_hostname,
        task_ref: null,
        resource_kind: null,
        provider_vm_id: null,
        binding_digest: plan.binding_digest,
        confirmation_token: plan.confirmation_token,
      },
    },
    fetchImpl
  );
  if (
    result.schema_version !== "oysterun.host_deprovision_result.v2" ||
    !new Set(["deprovisioned", "already_deprovisioned"]).has(result.status)
  ) {
    throw new Error("Cloud deprovision did not return a terminal result");
  }
  assertBinding(
    result,
    { ...binding, route_id: plan.route_id, binding_digest: plan.binding_digest },
    "Cloud deprovision result"
  );
  // The receipt carries the team's own VM binding beside the Cloud result.
  const receipt = { ...result, task_ref: taskRef, resource_kind: "provider_vm", provider_vm_id: providerVmId };
  writeRecoveryJournal(recoveryPath, {
    schema_version: "oysterun.remote_deprovision_recovery.v1",
    status: "terminal_result",
    ...recoveryBinding,
    result: receipt,
  });
  hostConfig.writeConfig({
    managed_tunnel_enabled: false,
    managed_tunnel_status: "deprovisioned",
    tunnel_provider: "none",
  });
  if (identity.cloud_registration_state !== "deprovisioned") {
    hostConfig.markCloudIdentityDeprovisioned({ expectedHostId: hostId });
  }
  const connectorStop = await stopConnectorAfterRetirement(stopConnectorImpl, configDir, hostname);
  rmSync(recoveryPath, { force: true });
  return { ...receipt, connector_stop: connectorStop };
}

export {
  managedConnectorPids,
  managedHostname,
  parseArgs,
  runRemoteWorkflow,
  stopManagedConnector,
};

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";
if (invokedPath === import.meta.url) {
  const { command, options } = parseArgs(process.argv.slice(2));
  runRemoteWorkflow(command, options)
    .then((result) => process.stdout.write(`${JSON.stringify(result)}\n`))
    .catch((error) => {
      process.stderr.write(
        `remote-test-environment-cloud-deprovision: ${error.message}\n`
      );
      process.exitCode = 1;
    });
}
