#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyManagedIdentity,
  requireCoherentManagedIdentity,
  requireForgettableTerminalIdentity,
  reusableRegistration,
} from "./managed-identity-lifecycle.mjs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const complete = {
  connection_mode: "cloud",
  host_id: "host-a",
  device_id: "host-a",
  host_credential: "credential-a",
  device_token: "credential-a",
  cloud_registration_state: "registered",
  managed_endpoint: "https://h-example.tunnel.oysterun.com",
  managed_tunnel_enabled: true,
  managed_tunnel_status: "ready",
  tunnel_provider: "frp",
  registered_at: "2026-08-06T00:00:00.000Z",
};

assert.equal(classifyManagedIdentity({}).state, "not_enrolled");
assert.equal(classifyManagedIdentity(complete).state, "registered_complete");

const reusable = reusableRegistration({
  ...complete,
  connection_mode: "direct",
});
assert.equal(reusable.host_id, "host-a");
assert.equal(reusable.host_credential, "credential-a");
// P296: a pre-P296 Direct-mode config with a registered identity is the same
// registered Host; setup reuses it instead of registering a second Host.
assert.equal(
  classifyManagedIdentity({ ...complete, connection_mode: "direct" }).state,
  "registered_complete"
);
assert.equal(
  reusableRegistration({
    ...complete,
    connection_mode: "direct",
    managed_tunnel_enabled: false,
    tunnel_provider: "none",
  }).host_id,
  "host-a"
);

for (const invalid of [
  { host_id: "host-a" },
  { registration_request_id: "request-a" },
  { ...complete, device_id: "host-b" },
  {
    ...complete,
    registration_request_id: "request-a",
    registration_request_credential: "request-credential",
  },
]) {
  assert.equal(
    classifyManagedIdentity(invalid).state,
    "invalid_partial_fail_closed"
  );
  assert.throws(() => requireCoherentManagedIdentity(invalid));
}

assert.throws(() => requireForgettableTerminalIdentity(complete));
assert.equal(
  requireForgettableTerminalIdentity({
    ...complete,
    cloud_registration_state: "deprovisioned",
  }).state,
  "deprovisioned_terminal"
);
assert.throws(
  () =>
    reusableRegistration({
      ...complete,
      cloud_registration_state: "deprovisioned",
    }),
  /use --forget-deprovisioned-identity first/
);

const setupSource = readFileSync(new URL("./setup.mjs", import.meta.url), "utf8");
const taskEnrollmentSource = readFileSync(new URL("./task-enrollment.mjs", import.meta.url), "utf8");
assert.match(setupSource, /reusableRegistration\(managedIdentity\)/);
assert.match(setupSource, /managedIdentitySource\(config\)/);
assert.match(setupSource, /taskEnvironmentRegistrationBinding\(\)/);
assert.match(setupSource, /from "\.\/task-enrollment\.mjs"/);
assert.match(taskEnrollmentSource, /OYSTERUN_TEST_ENVIRONMENT_TASK_REF/);
assert.match(taskEnrollmentSource, /OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND/);
assert.match(taskEnrollmentSource, /OYSTERUN_TEST_ENVIRONMENT_PROVIDER_VM_ID/);
assert.match(taskEnrollmentSource, /resourceKind === "local_mac"/);
assert.match(taskEnrollmentSource, /resourceKind === "provider_vm"/);
assert.doesNotMatch(setupSource, /buildDirectRuntimeTransition|configureDirectMode|configureCloudDirectMode/);

const conflictRoot = mkdtempSync(join(tmpdir(), "oysterun-p083-identity-conflict-"));
process.env.OYSTERUN_CONFIG_DIR = conflictRoot;
writeFileSync(
  join(conflictRoot, "cloud_identity.json"),
  `${JSON.stringify({
    device_id: "device-a",
    host_id: "device-b",
    device_token: "token-a",
    host_credential: "token-a",
  })}\n`
);
const conflictConfig = await import(`./config.mjs?p083-conflict=${Date.now()}`);
assert.throws(
  () => conflictConfig.readCloudIdentity(),
  /device_id\/host_id aliases conflict/
);
assert.match(setupSource, /--forget-deprovisioned-identity/);
assert.doesNotMatch(setupSource, /function clearCloudRegistration/);

console.log("Managed identity lifecycle tests passed");
