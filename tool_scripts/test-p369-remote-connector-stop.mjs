// P369 requirement 9 (P368 RCA): after the Cloud registration is retired the
// team cleanup tool stops the Host's FRPC found by the exact config and binary
// the Host launches; the receipt says stopped / not found. For a Host that owns
// a Managed route not found is never reported as success; a Host without a route
// has no Connector, so not found is its expected result.
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { managedConnectorPaths } from "../host-service/frp-agent.mjs";
import { hostStoragePath } from "../host-service/storage-layout.mjs";
import { migrateHostStorage } from "../host-service/storage-migration.mjs";
import {
  managedConnectorPids,
  runRemoteWorkflow,
  stopManagedConnector,
} from "./environment_remote_cloud_deprovision.mjs";

const root = mkdtempSync(join(tmpdir(), "p369-connector-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

function v2Host(name) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 12369 }));
  migrateHostStorage(dir, { assertQuiescent() {}, binding: { stack: "p369", port: 12369, host_role: "isolated_connector_fixture" } });
  return dir;
}

function fakeProc(entries) {
  const proc = join(root, `proc-${Math.random().toString(36).slice(2)}`);
  for (const [pid, args] of Object.entries(entries)) {
    mkdirSync(join(proc, pid), { recursive: true });
    writeFileSync(join(proc, pid, "cmdline"), `${args.join("\0")}\0`);
  }
  return proc;
}

test("the Connector is found by the exact binary and config the Host launches", () => {
  const host = v2Host("host-a");
  const other = v2Host("host-b");
  const paths = managedConnectorPaths(host);
  assert.match(paths.configPath, /credentials\/connectivity\/frpc\.toml$/);
  assert.match(paths.binaryPath, /cache\/frp\/0\.70\.1\/frpc$/);
  const otherPaths = managedConnectorPaths(other);
  const proc = fakeProc({
    101: [paths.binaryPath, "-c", paths.configPath],
    // The pre-P369 tool only matched a binary inside the config folder.
    102: [join(paths.configDir, "frpc"), "-c", paths.configPath],
    103: [otherPaths.binaryPath, "-c", otherPaths.configPath],
    104: [paths.binaryPath, "verify", "-c", paths.configPath],
  });
  assert.deepEqual(managedConnectorPids(host, { procRoot: proc }), [101]);
});

test("stop reports not_found when no exact Connector runs", async () => {
  const host = v2Host("host-c");
  assert.deepEqual(await stopManagedConnector(host, { findPids: () => [] }), {
    status: "not_found",
    stopped_pid_count: 0,
  });
});

function configModule(state) {
  return {
    readConfig: () => ({ managed_endpoint: null }),
    readCloudIdentity: () => ({ host_id: "host-p369", host_credential: "credential-p369", cloud_registration_state: state.marked ? "deprovisioned" : "registered" }),
    resolveCloudBackendStage: () => "prod",
    resolveCloudBackendUrl: () => "https://cloud.invalid",
    buildCloudApiUrl: (base, path) => base + path,
    writeConfig: (updates) => Object.assign(state.runtime, updates),
    markCloudIdentityDeprovisioned: ({ expectedHostId }) => (state.marked = expectedHostId),
  };
}

function retirementFixture({ routeId, hostname }) {
  const plan = {
    schema_version: "oysterun.host_deprovision_plan.v2",
    plan_id: "plan-p369",
    cloud_authority: "prod",
    host_id: "host-p369",
    route_id: routeId,
    managed_hostname: hostname,
    task_ref: null,
    resource_kind: null,
    provider_vm_id: null,
    actor_kind: "self",
    binding_digest: "d".repeat(64),
    confirmation_token: "t".repeat(43),
    expires_at: "2026-10-24T12:00:00",
  };
  const terminal = {
    schema_version: "oysterun.host_deprovision_result.v2",
    status: "deprovisioned",
    cloud_authority: "prod",
    host_id: plan.host_id,
    route_id: routeId,
    managed_hostname: hostname,
    task_ref: plan.task_ref,
    resource_kind: plan.resource_kind,
    provider_vm_id: plan.provider_vm_id,
    binding_digest: plan.binding_digest,
    deprovisioned_at: "2026-10-24T11:00:00",
  };
  const route = hostname
    ? Response.json({ route_id: routeId, managed_endpoint: `https://${hostname}` })
    : new Response(null, { status: 404 });
  return { plan, responses: [route, Response.json(plan), Response.json(terminal)] };
}

const notFound = async () => ({ status: "not_found", stopped_pid_count: 0 });

test("a Host without a Managed route finishes retirement when no Connector exists", async () => {
  const host = v2Host("host-d");
  const state = { runtime: {}, marked: null };
  const { responses } = retirementFixture({ routeId: null, hostname: null });
  const requests = [];
  const options = { config_dir: host, task_ref: "TASK-P369", provider_vm_id: "612013992" };
  const result = await runRemoteWorkflow("deprovision", options, {
    configModule: configModule(state),
    fetchImpl: async (url, init) => {
      requests.push({ path: new URL(url).pathname, body: init.body ? JSON.parse(init.body) : null });
      return responses.shift();
    },
    stopConnectorImpl: notFound,
  });
  assert.equal(result.status, "deprovisioned");
  assert.equal(result.connector_stop, "not_found");
  assert.equal(state.marked, "host-p369");
  assert.equal(existsSync(hostStoragePath(host, "deprovision-recovery.json")), false);
  // Unified Cloud request: no task, resource kind or provider identity.
  assert.deepEqual(requests[1], {
    path: "/api/deprovision/self/plan",
    body: { expected_route_id: null, expected_managed_hostname: null },
  });
  assert.deepEqual(
    [requests[2].body.task_ref, requests[2].body.resource_kind, requests[2].body.provider_vm_id],
    [null, null, null],
  );
});

test("a Host without a Managed route still stops a Connector that is running", async () => {
  const state = { runtime: {}, marked: null };
  const { responses } = retirementFixture({ routeId: null, hostname: null });
  const result = await runRemoteWorkflow(
    "deprovision",
    { config_dir: v2Host("host-f"), task_ref: "TASK-P369", provider_vm_id: "612013992" },
    {
      configModule: configModule(state),
      fetchImpl: async () => responses.shift(),
      stopConnectorImpl: async () => ({ status: "stopped", stopped_pid_count: 1, pid: 4242 }),
    },
  );
  assert.equal(result.connector_stop, "stopped");
});

test("a Host with a Managed route fails closed when the Connector is not found, and a rerun retries only the stop", async () => {
  const host = v2Host("host-e");
  const state = { runtime: {}, marked: null };
  const hostname = "h-abcdefghijklmnop.tunnel.oysterun.com";
  const { responses } = retirementFixture({ routeId: "route-p369", hostname });
  const options = {
    config_dir: host,
    task_ref: "TASK-P369",
    provider_vm_id: "612013992",
    managed_domain: "tunnel.oysterun.com",
  };
  await assert.rejects(
    runRemoteWorkflow("deprovision", options, {
      configModule: configModule(state),
      fetchImpl: async () => responses.shift(),
      stopConnectorImpl: notFound,
    }),
    /Cloud registration retired, but the managed connector was not found .*connector_stop=not_found; not reporting success/,
  );
  assert.equal(state.marked, "host-p369", "the Cloud step itself is terminal and recorded");
  const journal = hostStoragePath(host, "deprovision-recovery.json");
  assert.equal(JSON.parse(readFileSync(journal, "utf8")).status, "terminal_result", "a rerun retries only the stop");

  await assert.rejects(
    runRemoteWorkflow("deprovision", options, {
      configModule: configModule(state),
      fetchImpl: async () => new Response(null, { status: 500 }),
      stopConnectorImpl: notFound,
    }),
    /connector_stop=not_found/,
    "the recovery rerun keeps the route and fails closed too",
  );

  let fetches = 0;
  const rerun = await runRemoteWorkflow("deprovision", options, {
    configModule: configModule(state),
    fetchImpl: async () => {
      fetches += 1;
      return new Response(null, { status: 500 });
    },
    stopConnectorImpl: async () => ({ status: "stopped", stopped_pid_count: 1, pid: 4242 }),
  });
  assert.equal(fetches, 0);
  assert.equal(rerun.status, "deprovisioned");
  assert.equal(rerun.connector_stop, "stopped");
  // The team's VM binding stays on the tool's receipt for the registry check.
  assert.deepEqual(
    [rerun.task_ref, rerun.resource_kind, rerun.provider_vm_id],
    ["TASK-P369", "provider_vm", "612013992"],
  );
  assert.equal(existsSync(journal), false);
});
