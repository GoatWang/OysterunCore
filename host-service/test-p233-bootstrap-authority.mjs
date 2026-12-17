// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { validateP233BootstrapPlan, executeP233Bootstrap } from "../tool_scripts/p233_legacy_bootstrap.mjs";
import { resolveNodeNpmRuntimeIdentity } from "./node-npm-runtime-identity.mjs";
import { continuityDigest, continuityReceiptPath, prepareContinuity } from "./lifecycle-continuity.mjs";
import { digestContinuityPackage } from "./lifecycle-continuity-assets.mjs";
import { getServiceDefinitionIdentity } from "./lifecycle-service-render-bundle.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p233-plan-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const controller = join(root, "controller"), config = join(root, "host"), browser = join(root, "agents");
  for (const dir of [controller, config, browser, join(root, "archive/package")]) mkdirSync(dir, { recursive: true });
  const privateJson = (path, value) => writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  privateJson(join(controller, "package.json"), { name: "oysterun", version: "1.6.0-beta.23305" });
  privateJson(join(root, "archive/package/package.json"), { name: "oysterun", version: "1.6.0-beta.23305" });
  const artifact = join(root, "target.tgz");
  assert.equal(spawnSync("/usr/bin/tar", ["-czf", artifact, "-C", join(root, "archive"), "package"]).status, 0);
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  const service = getServiceDefinitionIdentity({ stackName: "p233_unit", configDir: config, homeDir: root });
  const p = { schema: "oysterun.p233.legacy_bootstrap.v1", mode: "task_owned", source_version: "1.5.7", target_version: "1.6.0-beta.23305",
    operation_id: "p233-plan", prefix: join(root, "prefix"), config_dir: config, browser_root: browser, owner_home: root,
    controller_root: controller, controller_tree_sha256: digestContinuityPackage(controller), artifact_path: artifact,
    node_bin: identity.node_path, npm_cli: identity.npm_cli_path, runtime_identity_digest: identity.toolchain_identity_digest,
    port: 49339, stack: "p233_unit", device_id: "p233-unit-device", managed_endpoint: "https://unit.example",
    service_label: service.serviceLabel, service_definition_path: service.definitionPath,
    credential_path: join(root, "credentials.json"), ownership_path: join(root, "ownership.json") };
  p.artifact_sha256 = continuityDigest(readFileSync(artifact));
  privateJson(p.credential_path, { username: "unit", password: "unit-only" });
  privateJson(p.ownership_path, { task: "P233", task_root: root, prefix: p.prefix, config_dir: config,
    port: p.port, stack: p.stack, service_definition: service.definitionPath });
  privateJson(join(config, "config.json"), { default_browse_path: browser, managed_endpoint: p.managed_endpoint });
  privateJson(join(config, "cloud_identity.json"), { host_id: p.device_id });
  const path = join(root, "plan.json");
  const validate = (patch = {}) => {
    const bytes = JSON.stringify({ ...p, ...patch }); writeFileSync(path, bytes, { mode: 0o600 });
    return validateP233BootstrapPlan(path, continuityDigest(bytes), { controllerRoot: controller });
  };
  return { p, path, root, validate };
}

test("one-time entry accepts only the exact private version/artifact/runtime/ownership boundary before any Host contact", (t) => {
  const f = fixture(t);
  assert.equal(f.validate().plan.operation_id, f.p.operation_id);
  for (const patch of [
    { source_version: "1.6.0-beta.2" }, { target_version: "1.6.0-beta.2" },
    { port: 8802 }, { stack: "production" }, { artifact_sha256: "0".repeat(64) },
    { controller_tree_sha256: "0".repeat(64) }, { runtime_identity_digest: "wrong" },
    { device_id: "another" }, { controller_root: join(f.p.prefix, "controller") },
  ]) assert.throws(() => f.validate(patch));
  assert.throws(() => validateP233BootstrapPlan(f.path, "0".repeat(64), { controllerRoot: f.p.controller_root }), { code: "p233_plan_hash" });
});

test("finalize cannot substitute a newly edited plan even when operation ID still matches", async (t) => {
  const f = fixture(t), reviewed = f.validate();
  prepareContinuity({ path: continuityReceiptPath(f.p.config_dir, f.p.operation_id), operationId: f.p.operation_id,
    source: { version: "1.5.7", runtime_identity_digest: f.p.runtime_identity_digest },
    target: { version: f.p.target_version, runtime_identity_digest: f.p.runtime_identity_digest },
    baseline: { host: { pid: 1 }, sessions: [], captured_at: new Date().toISOString() },
    authority: { reviewed_plan_sha256: "original-plan", controller_tree_sha256: f.p.controller_tree_sha256 } });
  await assert.rejects(executeP233Bootstrap("finalize", reviewed), { code: "p233_recovery_authority" });
});
