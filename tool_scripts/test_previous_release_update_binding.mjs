// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPreviousListenerBinding, waitForPreviousListenerBinding } from "./test_previous_release_update.mjs";

// Release Tooling Drift (beta.51 pre-check): the first login waits for the previous release's final listener binding.
function hostDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "previous-release-binding-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const writeBinding = (dir, hostId) => {
  mkdirSync(join(dir, "listener-identity"), { recursive: true });
  writeFileSync(join(dir, "listener-identity", "binding.json"), JSON.stringify({ version: 1, host_id: hostId, pin: "p", port: 1, origins: [] }));
};
const writeIdentity = (dir, deviceId) => {
  mkdirSync(join(dir, "credentials"), { recursive: true });
  writeFileSync(join(dir, "credentials", "cloud_identity.json"), JSON.stringify({ device_id: deviceId, host_id: deviceId }));
};
// Runs the check like waitFor, with a hook between attempts and a fixed attempt budget instead of wall time.
const steppedWait = (attempts, between = () => {}) => async (label, check) => {
  for (let i = 0; i < attempts; i += 1) {
    if (await check()) return true;
    between(i);
  }
  throw new Error(`timed out waiting for ${label}`);
};

test("a release without a listener binding (beta.49 and older) logs in at once", async (t) => {
  const dir = hostDir(t);
  let waited = false;
  const result = await waitForPreviousListenerBinding(dir, { status: "ok" }, { wait: async () => { waited = true; } });
  assert.equal(result, "no_listener_binding");
  assert.equal(waited, false);
});

test("the binding moving from local-<pin> to the Cloud device id is waited for", async (t) => {
  const dir = hostDir(t);
  writeBinding(dir, "local-abc");
  assert.equal(readPreviousListenerBinding(dir).ready, false);
  const result = await waitForPreviousListenerBinding(dir, { status: "ok", cli_listener: { certificate: "x" } }, {
    wait: steppedWait(5, (i) => {
      if (i === 0) writeIdentity(dir, "device-1"); // registration lands; binding still local
      if (i === 1) writeBinding(dir, "device-1"); // the Host rewrites its binding
    }),
  });
  assert.equal(result, "registered");
  assert.equal(readPreviousListenerBinding(dir).registeredId, "device-1");
});

test("a scenario Host that never registers fails clearly instead of logging in early", async (t) => {
  const dir = hostDir(t);
  writeBinding(dir, "local-abc");
  await assert.rejects(
    waitForPreviousListenerBinding(dir, { status: "ok", cli_listener: { certificate: "x" } }, { wait: steppedWait(3), timeoutMs: 180_000 }),
    /binding did not reach its registered Host id within 180 s \(binding host_id local-abc, Cloud identity missing\).*no login was attempted/,
  );
});

test("a binding file without cli_listener in /health is still waited for", async (t) => {
  const dir = hostDir(t);
  writeBinding(dir, "local-abc");
  writeIdentity(dir, "device-2");
  await assert.rejects(waitForPreviousListenerBinding(dir, { status: "ok" }, { wait: steppedWait(2) }), /binding host_id local-abc/);
  writeBinding(dir, "device-2");
  assert.equal(await waitForPreviousListenerBinding(dir, { status: "ok" }, { wait: steppedWait(1) }), "registered");
});
