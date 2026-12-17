// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, mkdirSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { initializeHostStorage } from "./storage-migration.mjs";
import { hostStoragePath } from "./storage-layout.mjs";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { resolveNodeNpmRuntimeIdentity } from "./node-npm-runtime-identity.mjs";
import { installOysterunUpdate } from "../tool_scripts/install_oysterun_update.mjs";
import { validateRestartReceipt } from "../tool_scripts/oysterun_update_restart_runner.mjs";

test("AT06/AT07 real tarball updater retains the v2 restore snapshot under canonical recovery geometry", async t => {
  const artifact = process.env.P299_INSTALLER_ARTIFACT;
  assert.ok(artifact && isAbsolute(artifact), "Explicit task tarball is required");
  const bytes = readFileSync(artifact);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), process.env.P299_INSTALLER_ARTIFACT_SHA256);
  const version = process.env.P299_INSTALLER_VERSION;
  assert.ok(version && version.includes("-p299."));
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p299-installed-update-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prefix = join(root, "prefix"), active = join(prefix, "lib/node_modules/oysterun"), config = join(root, "host");
  mkdirSync(active, {recursive:true});
  // A private package fixture; no Host or service is started by this test.
  writeAtomicJsonFile(join(active, "package.json"), {name:"oysterun",version:"0.0.0",type:"module"});
  initializeHostStorage(config, {binding:{scope:"isolated_installer_fixture",port:18789}});
  writeAtomicJsonFile(hostStoragePath(config,"config.json"), {port:18789});
  const restore = hostStoragePath(config,"restart-restore-state.json");
  writeAtomicJsonFile(restore, {fixture:"retained-before-update",sessions:[]});
  const before = readFileSync(restore);
  const identity = resolveNodeNpmRuntimeIdentity({nodeBin:process.execPath});
  const resultPath=join(root,"preparation.json"),id=randomUUID();
  await installOysterunUpdate({
    package_spec:resolve(artifact),expected_version:version,active_package_root:active,
    node_bin:identity.node_path,npm_cli:identity.npm_cli_path,identity_digest:identity.toolchain_identity_digest,
    config_dir:config,result_path:resultPath,operation_id:id,retain_for_restart:"1",
  });
  const receipt=JSON.parse(readFileSync(resultPath));
  assert.equal(receipt.status,"activation_pending_restart");
  assert.equal(receipt.configuration_status,"compatible");
  assert.equal(receipt.restart_restore_state_path,restore);
  assert.equal(receipt.had_pre_handoff_restart_restore_state,true);
  assert.deepEqual(readFileSync(receipt.saved_pre_handoff_restart_restore_state_path),before);
  assert.deepEqual(readFileSync(restore),before);
  assert.equal(existsSync(join(config,"restart-restore-state.json")),false);
  validateRestartReceipt({receipt,operationId:id,activePackageRoot:active,configDir:config});
  assert.throws(()=>validateRestartReceipt({receipt:{...receipt,restart_restore_state_path:join(config,"restart-restore-state.json")},operationId:id,activePackageRoot:active,configDir:config}),/restart restore state/);
});
