import { existsSync, readFileSync, realpathSync, statSync } from "fs";
import { basename, dirname } from "path";

export const OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV =
  "OYSTERUN_UPDATE_REGISTRY_STATE_PATH";

const OYSTERUN_TASK_REGISTRY_SCHEMA = "oysterun.p125.local_registry_fixture.v1";
const TASK_DASHBOARD_CREDENTIAL_CONTRACT =
  "custom_stack_task_unique_dashboard_credentials_v1";
const P125_NODE_LIFECYCLE_TASK_REF = "P125-NODE-LIFECYCLE";
const PROTECTED_NONPRODUCTION_PORTS = new Set([4402, 8802, 9902]);
const REQUIRED_PACKAGE_KEYS = Object.freeze(["A", "B", "C"]);
const REQUIRED_PACKAGE_ROLES = Object.freeze({
  A: "baseline",
  B: "beta",
  C: "latest",
});
const ACCEPTED_TASK_UPDATE_AUTHORITIES = Object.freeze({
  p125_node_mac_v1: Object.freeze({
    host_ref: "p125_node_mac_v1",
    stack: "p125_node_mac_v1",
    port: 4763,
    task_ref: P125_NODE_LIFECYCLE_TASK_REF,
  }),
  p125_node_do_v1: Object.freeze({
    host_ref: "p125_node_do_v1",
    stack: "p125_node_do_v1",
    port: 4764,
    task_ref: P125_NODE_LIFECYCLE_TASK_REF,
  }),
});

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isPlainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function readJsonObject(path, label) {
  if (!path || !existsSync(path)) {
    throw new Error(`${label} is missing`);
  }
  if (!statSync(path).isFile()) {
    throw new Error(`${label} is not a file`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed;
}

function sameRealpath(left, right) {
  if (!left || !right) return false;
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}

function parseUrl(value, label) {
  const normalized = normalizeString(value);
  if (!normalized) throw new Error(`${label} is required`);
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`${label} must be an absolute URL`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain embedded credentials`);
  }
  return parsed;
}

function parsePort(value, label) {
  if (Number.isInteger(value)) return value;
  if (typeof value === "number" && Number.isInteger(Number(value))) return Number(value);
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  throw new Error(`${label} must be an integer TCP port`);
}

function parseUrlPort(value, label) {
  const parsed = parseUrl(value, label);
  if (parsed.port) return Number(parsed.port);
  if (parsed.protocol === "http:") return 80;
  if (parsed.protocol === "https:") return 443;
  throw new Error(`${label} must use http or https`);
}

function assertLoopbackRegistryUrl(registryUrl) {
  const parsed = parseUrl(registryUrl, "task update registry URL");
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "http:") {
    throw new Error("task update registry URL must use local http");
  }
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error("task update registry URL must resolve to loopback");
  }
  return parsed;
}

function assertTaskCloudIdentity(cloudIdentity) {
  if (!isPlainObject(cloudIdentity)) {
    throw new Error("task Host cloud identity is missing");
  }
  const hostId =
    normalizeString(cloudIdentity.host_id) ||
    normalizeString(cloudIdentity.device_id);
  const deviceId =
    normalizeString(cloudIdentity.device_id) ||
    normalizeString(cloudIdentity.host_id);
  const credential =
    normalizeString(cloudIdentity.host_credential) ||
    normalizeString(cloudIdentity.device_token);
  const registeredAt = normalizeString(cloudIdentity.registered_at);
  if (
    normalizeString(cloudIdentity.cloud_registration_state) !== "registered" ||
    !hostId ||
    !deviceId ||
    hostId !== deviceId ||
    !credential ||
    !registeredAt ||
    !Number.isFinite(Date.parse(registeredAt))
  ) {
    throw new Error("task Host must have one exact registered cloud identity");
  }
  return {
    host_id: hostId,
    registered_at: registeredAt,
    cloud_registration_state: "registered",
  };
}

function requireAcceptedTaskUpdateIdentity(activeStackName) {
  const identity = ACCEPTED_TASK_UPDATE_AUTHORITIES[activeStackName];
  if (!identity) {
    throw new Error(
      "task update authority is limited to p125_node_mac_v1:4763 or p125_node_do_v1:4764 under P125-NODE-LIFECYCLE"
    );
  }
  return identity;
}

function assertTaskStackConfig({ activeStackName, config, acceptedTask }) {
  if (!isPlainObject(config)) {
    throw new Error("task Host config is missing");
  }
  const port = parsePort(config.port, "task Host config port");
  if (port !== acceptedTask.port) {
    throw new Error("task Host config port does not match the accepted task identity");
  }
  if (PROTECTED_NONPRODUCTION_PORTS.has(port)) {
    throw new Error("task update stack resolves to a protected Host port");
  }
  const dashboardScope = config.dashboard_credential_scope;
  if (
    !isPlainObject(dashboardScope) ||
    dashboardScope.contract !== TASK_DASHBOARD_CREDENTIAL_CONTRACT ||
    dashboardScope.stack_name !== activeStackName ||
    !normalizeString(dashboardScope.credential_id)
  ) {
    throw new Error("task Host dashboard credential scope is not exact");
  }
  if (normalizeString(config.display_name) !== activeStackName) {
    throw new Error("task Host display name does not match the active stack");
  }
  for (const key of ["direct_host_url", "public_base_url"]) {
    if (normalizeString(config[key]) && parseUrlPort(config[key], key) !== port) {
      throw new Error(`${key} does not match the task Host port`);
    }
  }
  const browseRoot = normalizeString(config.default_browse_path);
  if (!browseRoot || basename(browseRoot) !== activeStackName) {
    throw new Error("task Host Browser Root is not stack-local");
  }
  return {
    port,
    dashboard_credential_scope: {
      contract: dashboardScope.contract,
      stack_name: dashboardScope.stack_name,
      credential_id: dashboardScope.credential_id,
    },
    default_browse_path: browseRoot,
  };
}

function assertTaskRegistryState({ activeStackName, registry, env }) {
  const statePath = normalizeString(env?.[OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV]);
  if (!statePath) {
    throw new Error(`${OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV} is required`);
  }
  const state = readJsonObject(statePath, "task update registry state");
  if (state.schema !== OYSTERUN_TASK_REGISTRY_SCHEMA) {
    throw new Error("task update registry state schema is not accepted");
  }
  const registryUrl = normalizeString(registry?.url);
  if (!registry?.override_active || !registryUrl) {
    throw new Error("task update registry requires OYSTERUN_UPDATE_REGISTRY_URL");
  }
  assertLoopbackRegistryUrl(registryUrl);
  if (normalizeString(state.registry?.url) !== registryUrl) {
    throw new Error("task update registry URL does not match the active override");
  }
  if (
    state.registry?.public_publish_allowed !== false ||
    state.registry?.global_npmrc_allowed !== false ||
    state.registry?.proxy_dependencies !== true
  ) {
    throw new Error("task update registry publish/global npm guards are not exact");
  }
  if (!sameRealpath(state.paths?.state, statePath)) {
    throw new Error("task update registry state path is not self-bound");
  }
  const workspace = normalizeString(state.workspace);
  if (!workspace || !sameRealpath(dirname(statePath), workspace)) {
    throw new Error("task update registry workspace does not own the state file");
  }
  if (!normalizeString(state.task_ref) || !normalizeString(state.source_ref)) {
    throw new Error("task update registry state is missing task/source identity");
  }
  if (!Array.isArray(state.packages) || state.packages.length !== 3) {
    throw new Error("task update registry must contain exactly A/B/C packages");
  }
  const byKey = new Map(state.packages.map((entry) => [entry?.key, entry]));
  for (const key of REQUIRED_PACKAGE_KEYS) {
    const entry = byKey.get(key);
    if (
      !isPlainObject(entry) ||
      entry.name !== "oysterun" ||
      entry.role !== REQUIRED_PACKAGE_ROLES[key] ||
      !normalizeString(entry.version) ||
      !/^[a-f0-9]{64}$/.test(entry.tarball_sha256 || "") ||
      !normalizeString(entry.tarball_integrity) ||
      !/^[a-f0-9]{64}$/.test(entry.package_manifest_sha256 || "")
    ) {
      throw new Error(`task update registry package ${key} is not exact`);
    }
  }
  if (
    state.dist_tags?.beta !== byKey.get("B").version ||
    state.dist_tags?.latest !== byKey.get("C").version
  ) {
    throw new Error("task update registry dist-tags do not match B/C packages");
  }
  return {
    schema: state.schema,
    task_ref: state.task_ref,
    source_ref: state.source_ref,
    state_path: realpathSync(statePath),
    workspace: realpathSync(workspace),
    registry_url: registryUrl,
    active_stack: activeStackName,
    dist_tags: {
      beta: state.dist_tags.beta,
      latest: state.dist_tags.latest,
    },
  };
}

export function isRouteCUpdateVerificationStackName(stackName) {
  return /^test[0-9]+$/.test(stackName) || /^test_w[0-9]+$/.test(stackName);
}

export function resolveRegisteredTaskUpdateAuthority({
  activeStackName,
  registry,
  config,
  cloudIdentity,
  env = process.env,
} = {}) {
  const stackName = normalizeString(activeStackName);
  if (!stackName || stackName === "production") {
    throw new Error("task update authority requires a nonproduction stack");
  }
  if (isRouteCUpdateVerificationStackName(stackName)) {
    throw new Error("Route C update verification stacks use the Route C authority");
  }
  const acceptedTask = requireAcceptedTaskUpdateIdentity(stackName);
  const stackConfig = assertTaskStackConfig({
    activeStackName: stackName,
    config,
    acceptedTask,
  });
  const cloud = assertTaskCloudIdentity(cloudIdentity);
  const registryState = assertTaskRegistryState({
    activeStackName: stackName,
    registry,
    env,
  });
  return {
    authority: "registered_task_update_verification",
    active_stack: stackName,
    accepted_task_identity: acceptedTask,
    stack_config: stackConfig,
    cloud_identity: cloud,
    registry_state: registryState,
  };
}

export function evaluateOysterunUpdateSupport({
  activeStackName,
  registry = null,
  config = null,
  cloudIdentity = null,
  env = process.env,
} = {}) {
  const stackName = normalizeString(activeStackName);
  if (stackName === "production") {
    return {
      supported: true,
      authority: "production_npm_host_stack",
      reason: null,
    };
  }
  if (isRouteCUpdateVerificationStackName(stackName)) {
    let overrideActive = registry?.override_active === true;
    if (!registry && normalizeString(env?.OYSTERUN_UPDATE_REGISTRY_URL)) {
      try {
        const parsed = parseUrl(
          env.OYSTERUN_UPDATE_REGISTRY_URL,
          "OYSTERUN_UPDATE_REGISTRY_URL"
        );
        overrideActive = parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        overrideActive = false;
      }
    }
    return {
      supported: overrideActive,
      authority: overrideActive ? "route_c_update_verification_stack" : null,
      reason: overrideActive
        ? null
        : "Route C update verification requires OYSTERUN_UPDATE_REGISTRY_URL",
    };
  }
  try {
    const authority = resolveRegisteredTaskUpdateAuthority({
      activeStackName: stackName,
      registry,
      config,
      cloudIdentity,
      env,
    });
    return {
      supported: true,
      authority: authority.authority,
      reason: null,
      registered_task_authority: authority,
    };
  } catch (error) {
    return {
      supported: false,
      authority: null,
      reason: error?.message || String(error),
    };
  }
}
