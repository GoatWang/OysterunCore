// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const configDir = mkdtempSync(join(tmpdir(), "oysterun-p037-registration-"));
process.env.OYSTERUN_CONFIG_DIR = configDir;

const {
  ensureCloudRegistrationRequest,
  getCloudIdentityPath,
  readCloudIdentity,
  writeCloudIdentity,
} = await import("./config.mjs");

try {
  const first = ensureCloudRegistrationRequest();
  const second = ensureCloudRegistrationRequest();
  assert.deepEqual(second, first);
  assert.match(first.registration_request_id, /^[0-9a-f-]{36}$/);
  assert.ok(first.registration_request_credential.length >= 32);

  const pending = readCloudIdentity();
  assert.equal(pending.cloud_registration_state, "pending");
  assert.equal(
    pending.registration_request_id,
    first.registration_request_id,
  );
  assert.equal(
    pending.registration_request_credential,
    first.registration_request_credential,
  );

  writeCloudIdentity({
    host_id: first.registration_request_id,
    host_credential: first.registration_request_credential,
    device_id: first.registration_request_id,
    device_token: first.registration_request_credential,
    cloud_registration_state: "registered",
    registration_request_id: null,
    registration_request_credential: null,
  });
  const registered = readCloudIdentity();
  assert.equal(registered.registration_request_id, undefined);
  assert.equal(registered.registration_request_credential, undefined);
  assert.equal(registered.cloud_registration_state, "registered");

  const afterRegistration = ensureCloudRegistrationRequest();
  assert.deepEqual(afterRegistration, first);

  const raw = readFileSync(getCloudIdentityPath(), "utf-8");
  assert.ok(!raw.includes("registration_request_id"));
  assert.ok(!raw.includes("registration_request_credential"));

  console.log("P037 cloud registration idempotency: PASS");
} finally {
  rmSync(configDir, { recursive: true, force: true });
}
