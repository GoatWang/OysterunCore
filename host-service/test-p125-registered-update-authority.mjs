// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV,
  evaluateOysterunUpdateSupport,
} from "./registered-update-authority.mjs";

const MAC_STACK = "p125_node_mac_v1";
const DO_STACK = "p125_node_do_v1";
const P125_NODE_LIFECYCLE_TASK_REF = "P125-NODE-LIFECYCLE";
const TASK_REGISTRY_URL = "http://127.0.0.1:48756";

function packageEntry(key, role, version) {
  return {
    key,
    role,
    name: "oysterun",
    version,
    tarball_sha256: `${key.toLowerCase()}`.repeat(64).slice(0, 64),
    tarball_integrity: `sha512-${key.repeat(8)}`,
    package_manifest_sha256: `${key.toLowerCase()}`.repeat(64).slice(0, 64),
  };
}

function writeRegistryState(root, { registryUrl = TASK_REGISTRY_URL } = {}) {
  const workspace = join(root, "registry");
  mkdirSync(workspace, { recursive: true });
  const statePath = join(workspace, "registry-state.json");
  const packages = [
    packageEntry("A", "baseline", "1.5.608230756-p125n.rev756.test.a"),
    packageEntry("B", "beta", "1.5.608230756-p125n.rev756.test.b"),
    packageEntry("C", "latest", "1.5.608230756"),
  ];
  writeFileSync(
    statePath,
    `${JSON.stringify(
      {
        schema: "oysterun.p125.local_registry_fixture.v1",
        task_ref: "P125-N-B-MAC-VISIBLE-NORMAL-BETA-LATEST-REV756-01",
        source_ref: "15ec3eb2cf7421ac1cd3cb91b3455d102fffd94d",
        workspace,
        registry: {
          host: "127.0.0.1",
          port: 48756,
          url: registryUrl,
          upstream_registry: "https://registry.npmjs.org",
          proxy_dependencies: true,
          public_publish_allowed: false,
          global_npmrc_allowed: false,
        },
        dist_tags: {
          beta: packages[1].version,
          latest: packages[2].version,
        },
        packages,
        paths: {
          state: statePath,
        },
      },
      null,
      2
    )}\n`
  );
  return statePath;
}

function acceptedPortForStack(stackName) {
  if (stackName === MAC_STACK) return 4763;
  if (stackName === DO_STACK) return 4764;
  return 4777;
}

function taskConfig(root, stackName = MAC_STACK) {
  const port = acceptedPortForStack(stackName);
  return {
    port,
    direct_host_url: `http://localhost:${port}`,
    public_base_url: `http://localhost:${port}`,
    display_name: stackName,
    default_browse_path: join(root, "browser_roots", stackName),
    dashboard_credential_scope: {
      contract: "custom_stack_task_unique_dashboard_credentials_v1",
      stack_name: stackName,
      credential_id: "cb1e38d3dec443fe3085c5499e977a12",
    },
  };
}

function registeredCloudIdentity() {
  return {
    host_id: "3b4b4f34-9c86-4427-933c-358253bc4f1a",
    device_id: "3b4b4f34-9c86-4427-933c-358253bc4f1a",
    host_credential: "redacted-test-credential",
    device_token: "redacted-test-credential",
    cloud_registration_state: "registered",
    registered_at: "2026-08-23T12:16:52.199Z",
  };
}

function taskRegistry() {
  return {
    url: TASK_REGISTRY_URL,
    source: "override",
    override_active: true,
  };
}

test("P125 registered task update authority accepts exact Mac and DO P125 identities", (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p125-update-authority-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = writeRegistryState(root);
  const cases = [
    { stackName: MAC_STACK, port: 4763 },
    { stackName: DO_STACK, port: 4764 },
  ];
  for (const { stackName, port } of cases) {
    const result = evaluateOysterunUpdateSupport({
      activeStackName: stackName,
      registry: taskRegistry(),
      config: taskConfig(root, stackName),
      cloudIdentity: registeredCloudIdentity(),
      env: {
        [OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV]: statePath,
      },
    });
    assert.equal(result.supported, true, `${stackName} must be eligible`);
    assert.equal(result.authority, "registered_task_update_verification");
    assert.equal(result.registered_task_authority.active_stack, stackName);
    assert.equal(result.registered_task_authority.stack_config.port, port);
    assert.deepEqual(result.registered_task_authority.accepted_task_identity, {
      host_ref: stackName,
      stack: stackName,
      port,
      task_ref: P125_NODE_LIFECYCLE_TASK_REF,
    });
  }
});

test("P125 registered task update authority rejects arbitrary self-consistent registered stacks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p125-update-authority-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = writeRegistryState(root);
  const result = evaluateOysterunUpdateSupport({
    activeStackName: "arbitrary_registered_update_stack",
    registry: taskRegistry(),
    config: taskConfig(root, "arbitrary_registered_update_stack"),
    cloudIdentity: registeredCloudIdentity(),
    env: {
      [OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV]: statePath,
    },
  });
  assert.equal(result.supported, false);
  assert.match(result.reason, /limited to p125_node_mac_v1:4763 or p125_node_do_v1:4764/);
});

test("P125 registered task update authority rejects an unregistered exact stack", (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p125-update-authority-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = writeRegistryState(root);
  const result = evaluateOysterunUpdateSupport({
    activeStackName: MAC_STACK,
    registry: taskRegistry(),
    config: taskConfig(root, MAC_STACK),
    cloudIdentity: {
      ...registeredCloudIdentity(),
      cloud_registration_state: "unregistered",
    },
    env: {
      [OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV]: statePath,
    },
  });
  assert.equal(result.supported, false);
  assert.match(result.reason, /registered cloud identity/);
});

test("P125 registered task update authority preserves production and Route C behavior", () => {
  assert.equal(
    evaluateOysterunUpdateSupport({ activeStackName: "production" }).supported,
    true
  );
  assert.equal(
    evaluateOysterunUpdateSupport({
      activeStackName: "test_w117",
      registry: { url: "http://127.0.0.1:48756", override_active: true },
    }).supported,
    true
  );
  assert.equal(
    evaluateOysterunUpdateSupport({
      activeStackName: "test3",
      registry: { url: "https://registry.npmjs.org", override_active: false },
    }).supported,
    false
  );
});

test("P125 registered task update authority fails closed on missing or mismatched registry authority", (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p125-update-authority-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = writeRegistryState(root, {
    registryUrl: "http://127.0.0.1:49999",
  });
  const missing = evaluateOysterunUpdateSupport({
    activeStackName: MAC_STACK,
    registry: taskRegistry(),
    config: taskConfig(root),
    cloudIdentity: registeredCloudIdentity(),
    env: {},
  });
  assert.equal(missing.supported, false);
  assert.match(missing.reason, /OYSTERUN_UPDATE_REGISTRY_STATE_PATH/);

  const mismatched = evaluateOysterunUpdateSupport({
    activeStackName: MAC_STACK,
    registry: taskRegistry(),
    config: taskConfig(root),
    cloudIdentity: registeredCloudIdentity(),
    env: {
      [OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV]: statePath,
    },
  });
  assert.equal(mismatched.supported, false);
  assert.match(mismatched.reason, /registry URL does not match/);
});

test("P125 registered task update authority fails closed on mismatched Host registration", (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p125-update-authority-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = writeRegistryState(root);
  const result = evaluateOysterunUpdateSupport({
    activeStackName: MAC_STACK,
    registry: taskRegistry(),
    config: {
      ...taskConfig(root),
      dashboard_credential_scope: {
        contract: "custom_stack_task_unique_dashboard_credentials_v1",
        stack_name: "other_stack",
        credential_id: "cb1e38d3dec443fe3085c5499e977a12",
      },
    },
    cloudIdentity: registeredCloudIdentity(),
    env: {
      [OYSTERUN_UPDATE_REGISTRY_STATE_PATH_ENV]: statePath,
    },
  });
  assert.equal(result.supported, false);
  assert.match(result.reason, /dashboard credential scope/);
});

test("P125 registered task update authority state path is preserved through Host runner source", () => {
  const serviceCommon = readFileSync(
    new URL("../tool_scripts/oysterun_service_common.sh", import.meta.url),
    "utf-8"
  );
  const launchAgentInstaller = readFileSync(
    new URL("../tool_scripts/install_oysterun_launch_agents.sh", import.meta.url),
    "utf-8"
  );
  assert.match(
    serviceCommon,
    /ROUTEC_HOST_ENV_ALLOWLIST=\([\s\S]*OYSTERUN_UPDATE_REGISTRY_URL[\s\S]*OYSTERUN_UPDATE_REGISTRY_STATE_PATH/
  );
  // P659: the definition preflight compares the installed definition with
  // this render field by field, so the registry state path is an owned field.
  const renderer = readFileSync(
    new URL("./service-definition-migration.mjs", import.meta.url),
    "utf-8"
  );
  assert.match(renderer, /environment\.OYSTERUN_UPDATE_REGISTRY_STATE_PATH = bundle\.update\.state_path/);
  assert.match(launchAgentInstaller, /render_macos_launch_agent_definition/);
  assert.match(serviceCommon, /state_path: e\.OYSTERUN_UPDATE_REGISTRY_STATE_PATH \|\| null/);
});
