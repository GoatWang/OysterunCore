// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import {
  hostStoragePath,
  lifecycleReceiptName,
  rebindableLifecycleReceipt,
  resolveHostStorage,
  storageRelativePath,
  unparsedLifecycleHistory,
} from "./storage-layout.mjs";
import {
  migrateHostStorage,
  planHostStorageMigration,
  rollbackHostStorage,
  storageMigrationFiles,
} from "./storage-migration.mjs";
import { createContinuityStorageRebinder } from "./storage-continuity.mjs";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { hashDashboardPassword, verifyDashboardPassword } from "./dashboard-password.mjs";
import { prepareContinuity, readContinuity } from "./lifecycle-continuity.mjs";
import {
  resolveNodeNpmRuntimeIdentity,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";
import {
  installOysterunUpdate,
  verifyTargetStorageMigration,
} from "../tool_scripts/install_oysterun_update.mjs";

const REPO = realpathSync(join(import.meta.dirname, ".."));
const STACK = "p335-fixture";
const PORT = 18735;
const binding = {
  stack: STACK,
  port: PORT,
  service_label: "com.oysterun.host.p335-fixture",
  package_root: REPO,
};
const quiet = () => {};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
// The production failure's exact name shape (operation cd8e557c).
const STRAY = (id) => `continuity-${id}.json.before-cloud-acceptance.json`;

function fixture(t, prefix = "oysterun-p335-") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function receipt(root, operationId, { port = PORT, stack = STACK } = {}) {
  const path = join(root, `operation_logs/continuity-${operationId}.json`);
  mkdirSync(join(root, "operation_logs"), { recursive: true });
  prepareContinuity({
    path,
    operationId,
    source: { version: "1.6.0-beta.21", runtime_identity_digest: "a".repeat(64) },
    target: { version: "1.6.0-beta.23", runtime_identity_digest: "a".repeat(64) },
    baseline: {
      captured_at: new Date().toISOString(),
      host: { pid: 999999, port, stack, config_dir: root },
      sessions: [],
    },
  });
  return path;
}
// A v1 Host with every receipt kind and the production stray file.
function legacyHost(root, extra = []) {
  writeAtomicJsonFile(join(root, "config.json"), { port: PORT });
  const id = randomUUID();
  const path = receipt(root, id);
  writeFileSync(`${path}.restore`, JSON.stringify({ sessions: [] }) + "\n", { mode: 0o600 });
  writeFileSync(`${path}.user-path`, JSON.stringify({ status: "verified" }) + "\n", { mode: 0o600 });
  writeFileSync(`${path}.probe`, "synthetic-probe-grant\n", { mode: 0o600 });
  const unparsed = {};
  for (const name of [STRAY(id), ...extra.map((make) => make(id))]) {
    // Pre-acceptance copies retain a receipt-like body that never re-validates.
    const bytes = Buffer.from(
      JSON.stringify({ operation_id: id, captured_at: "2026-10-11T00:00:00Z", note: name }, null, 2) + "\n"
    );
    writeFileSync(join(root, "operation_logs", name), bytes, { mode: 0o600 });
    unparsed[`operation_logs/${name}`] = sha(bytes);
  }
  return { id, path, unparsed };
}
const ODD_NAMES = [
  (id) => `continuity-${id}.json.bak`,
  (id) => `continuity-${id}.json.tmp`,
  (id) => `continuity-${id}.json.restore.old`,
  () => "continuity-a.b.c.json",
  () => "continuity-v1.2.3.json.user-path",
  () => "continuity-no-extension",
];
const rebinder = (root) => createContinuityStorageRebinder(root, binding);
const migrate = (root) =>
  migrateHostStorage(root, { assertQuiescent: quiet, binding, rebind: rebinder(root) });
// Directory mtimes prove the planner created nothing; the update tests ignore
// them because the operation's own receipt is rewritten beside the Host data.
function tree(root, { directoryTimes = true } = {}) {
  const out = {};
  const visit = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), stat = lstatSync(path);
      if (stat.isDirectory()) visit(path);
      out[relative(root, path)] = [
        stat.mode,
        stat.isFile() || directoryTimes ? stat.mtimeMs : null,
        stat.isFile() ? sha(readFileSync(path)) : null,
      ];
    }
  };
  visit(root);
  return out;
}

test("R1 one receipt rule drives selection, rebind and the v2 mapping", () => {
  const id = randomUUID();
  for (const [name, kind] of [
    [`continuity-${id}.json`, "receipt"],
    [`continuity-${id}.json.restore`, "restore"],
    [`continuity-${id}.json.user-path`, "user-path"],
    [`continuity-${id}.json.probe`, "probe"],
  ]) {
    assert.deepEqual(lifecycleReceiptName(name), { operationId: id, kind });
    assert.equal(unparsedLifecycleHistory(`operation_logs/${name}`), false);
    assert.equal(Boolean(rebindableLifecycleReceipt(`operation_logs/${name}`)), kind !== "probe");
  }
  assert.equal(storageRelativePath(`operation_logs/continuity-${id}.json.probe`), `credentials/lifecycle/continuity-${id}.probe`);
  for (const make of [STRAY, ...ODD_NAMES]) {
    const legacy = `operation_logs/${make(id)}`;
    assert.equal(lifecycleReceiptName(make(id)), null, legacy);
    assert.equal(rebindableLifecycleReceipt(legacy), null, legacy);
    assert.equal(unparsedLifecycleHistory(legacy), true, legacy);
    assert.equal(storageRelativePath(legacy), `state/lifecycle/operations/${make(id)}`, legacy);
  }
  // The rebinder refuses exactly what the selection never hands it.
  assert.throws(
    () => rebinder("/private/tmp/p335-unused")({ file: `operation_logs/${STRAY(id)}`, body: Buffer.alloc(0), generation: "g" }),
    /Unrecognized lifecycle storage migration family/
  );
});

for (const [label, extra] of [
  ["V1 production stray file", []],
  ["V2 other unrecognized continuity names", ODD_NAMES],
])
  test(`${label}: migration succeeds, unparsed history moves byte-for-byte, receipts rebind, rollback restores`, (t) => {
    const root = fixture(t);
    const { id, path, unparsed } = legacyHost(root, extra);
    const restoreBytes = readFileSync(`${path}.restore`), userPathBytes = readFileSync(`${path}.user-path`);
    const layout = migrate(root);
    assert.equal(layout.version, 2);
    for (const [legacy, digest] of Object.entries(unparsed)) {
      const moved = join(root, storageRelativePath(legacy));
      assert.match(relative(root, moved), /^state\/lifecycle\/operations\/continuity-/);
      assert.equal(sha(readFileSync(moved)), digest, legacy);
      assert.equal(sha(readFileSync(join(root, legacy))), digest, `${legacy} source retained`);
      assert.equal(lstatSync(moved).mode & 0o777, 0o600);
    }
    const journal = JSON.parse(readFileSync(join(root, "state/migrations/storage-v2.json"), "utf8"));
    assert.equal(journal.phase, "committed");
    assert.deepEqual(journal.unparsed_lifecycle_history, Object.keys(unparsed).sort());
    for (const file of Object.keys(unparsed)) assert.ok(journal.files.includes(file));
    const rebound = readContinuity(layout.path(`operation_logs/continuity-${id}.json`), id);
    assert.equal(rebound.storage_binding_migration.generation, layout.generation);
    assert.deepEqual(readFileSync(layout.path(`operation_logs/continuity-${id}.json.restore`)), restoreBytes);
    assert.deepEqual(readFileSync(layout.path(`operation_logs/continuity-${id}.json.user-path`)), userPathBytes);
    assert.equal(readFileSync(join(root, `credentials/lifecycle/continuity-${id}.probe`), "utf8"), "synthetic-probe-grant\n");
    // The shipped migration CLI uses the same rule: a second pass is a no-op.
    assert.equal(migrate(root).generation, layout.generation);
    rmSync(join(root, Object.keys(unparsed)[0]));
    rollbackHostStorage(root, { assertQuiescent: quiet, binding, rebind: rebinder(root) });
    assert.equal(resolveHostStorage(root).version, 1);
    for (const [legacy, digest] of Object.entries(unparsed))
      assert.equal(sha(readFileSync(join(root, legacy))), digest, `${legacy} restored`);
  });

test("V3 planner rehearses the migration without writing and names the failing file and rule", (t) => {
  const root = fixture(t);
  const { unparsed } = legacyHost(root, ODD_NAMES);
  const before = tree(root);
  const plan = planHostStorageMigration(root, { binding, rebind: rebinder(root) });
  assert.equal(plan.required, true);
  assert.deepEqual(plan.unparsed_lifecycle_history, Object.keys(unparsed).sort());
  assert.equal(plan.files, storageMigrationFiles(root).length);
  assert.deepEqual(plan.stale_destinations, []);
  assert.deepEqual(tree(root), before, "pre-check wrote nothing");
  assert.equal(existsSync(join(root, "state")), false);

  const foreign = randomUUID();
  receipt(root, foreign, { port: PORT + 1 });
  let observed = tree(root);
  assert.throws(
    () => planHostStorageMigration(root, { binding, rebind: rebinder(root) }),
    (error) =>
      error.storage_file === `operation_logs/continuity-${foreign}.json` &&
      error.message === `operation_logs/continuity-${foreign}.json: Lifecycle storage migration Host binding mismatch`
  );
  assert.deepEqual(tree(root), observed, "failed pre-check wrote nothing");
  rmSync(join(root, `operation_logs/continuity-${foreign}.json`));
  const broken = randomUUID();
  writeFileSync(join(root, `operation_logs/continuity-${broken}.json`), '{"device_token":"synthetic-secret-value"', { mode: 0o600 });
  observed = tree(root);
  assert.throws(
    () => planHostStorageMigration(root, { binding, rebind: rebinder(root) }),
    (error) =>
      error.message === `operation_logs/continuity-${broken}.json: Invalid Host storage JSON` &&
      !error.message.includes("synthetic-secret-value")
  );
  assert.deepEqual(tree(root), observed, "failed pre-check wrote nothing");
  rmSync(join(root, `operation_logs/continuity-${broken}.json`));
  migrate(root);
  assert.deepEqual(planHostStorageMigration(root, { binding }), { required: false, files: 0, unparsed_lifecycle_history: [], stale_destinations: [] });
});

// A staged target tarball whose pre-check is this checkout's shipped entry.
function targetTarball(t, base, { precheck = true } = {}) {
  const pkg = join(base, "target-src");
  for (const dir of ["tool_scripts", "host-service/cli", "bin"]) mkdirSync(join(pkg, dir), { recursive: true });
  writeAtomicJsonFile(join(pkg, "package.json"), {
    name: "oysterun", version: "1.6.0-beta.33501", type: "module",
    bin: { oysterun: "bin/oysterun.mjs" }, oysterun_storage_layout_version: 2,
  });
  writeFileSync(join(pkg, "bin/oysterun.mjs"), "#!/usr/bin/env node\n");
  writeFileSync(join(pkg, "tool_scripts/verify_oysterun_runtime.mjs"), "process.exit(0);\n");
  writeFileSync(join(pkg, "host-service/config.mjs"),
    "import { join } from 'node:path';\nexport const getConfigPath = () => join(process.env.OYSTERUN_CONFIG_DIR, 'config.json');\nexport const readConfig = () => ({});\n");
  if (precheck)
    writeFileSync(join(pkg, "host-service/cli/check-storage-migration.mjs"),
      `import ${JSON.stringify(join(REPO, "host-service/cli/check-storage-migration.mjs"))};\n`);
  const packed = spawnSync(process.execPath, [resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath }).npm_cli_path,
    "pack", "--pack-destination", base], { cwd: pkg, encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  return join(base, packed.stdout.trim().split("\n").at(-1));
}
function updateFixture(t) {
  const base = fixture(t, "oysterun-p335-update-");
  const stacks = join(base, "stacks"), root = join(stacks, STACK, "host");
  mkdirSync(root, { recursive: true });
  process.env.OYSTERUN_STACKS_DIR = stacks;
  process.env.OYSTERUN_NODE_BIN = process.execPath;
  t.after(() => { delete process.env.OYSTERUN_STACKS_DIR; delete process.env.OYSTERUN_NODE_BIN; });
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(root, identity);
  const host = legacyHost(root, ODD_NAMES);
  const active = join(base, "prefix/lib/node_modules/oysterun");
  mkdirSync(join(active, "bin"), { recursive: true });
  writeAtomicJsonFile(join(active, "package.json"), { name: "oysterun", version: "1.6.0-beta.21", type: "module" });
  const operationId = randomUUID();
  const continuityPath = receipt(root, operationId);
  // Stand-in for the running source Host; the pre-check must leave it alone.
  const hostProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => hostProcess.kill());
  return { base, root, identity, active, operationId, continuityPath, hostProcess, host };
}
const updateArgs = (f, tarball) => ({
  package_spec: tarball, expected_version: "1.6.0-beta.33501", active_package_root: f.active,
  node_bin: f.identity.node_path, npm_cli: f.identity.npm_cli_path, identity_digest: f.identity.toolchain_identity_digest,
  config_dir: f.root, result_path: join(f.base, "preparation.json"), operation_id: f.operationId,
  continuity_path: f.continuityPath, retain_for_restart: "1",
});

test("V3 update stops at preflight on a failing pre-check: Host running, package and storage unchanged, reason names file and rule", async (t) => {
  const f = updateFixture(t);
  const foreign = randomUUID();
  receipt(f.root, foreign, { port: PORT + 1 });
  const tarball = targetTarball(t, f.base);
  const before = tree(f.root, { directoryTimes: false }), activeBefore = readFileSync(join(f.active, "package.json"));
  await assert.rejects(installOysterunUpdate(updateArgs(f, tarball)),
    new RegExp(`Host storage migration pre-check failed: operation_logs/continuity-${foreign}\\.json: Lifecycle storage migration Host binding mismatch`));
  const result = JSON.parse(readFileSync(join(f.base, "preparation.json"), "utf8"));
  assert.equal(result.status, "failed");
  assert.equal(result.failure_code, "config_compatibility_failed");
  assert.equal(result.package_mutated, false);
  assert.equal(result.package_load_status, "staged_verified");
  assert.equal(result.configuration_status, "not_started");
  assert.deepEqual(result.storage_migration_precheck, { status: "failed" });
  assert.match(result.error, /operation_logs\/continuity-[0-9a-f-]+\.json: Lifecycle storage migration Host binding mismatch/);
  assert.equal(f.hostProcess.exitCode, null, "source Host stand-in still running");
  assert.doesNotThrow(() => process.kill(f.hostProcess.pid, 0));
  assert.deepEqual(readFileSync(join(f.active, "package.json")), activeBefore, "active package unchanged");
  assert.equal(resolveHostStorage(f.root).version, 1);
  const after = tree(f.root, { directoryTimes: false });
  const changed = Object.keys(after).filter((path) => JSON.stringify(after[path]) !== JSON.stringify(before[path]));
  // Only the operation's own receipt records its failure; no storage family was written.
  assert.deepEqual(changed.filter((path) => path !== `operation_logs/continuity-${f.operationId}.json`), []);
  assert.equal(readContinuity(f.continuityPath, f.operationId).state, "RECOVERY_REQUIRED");
});

test("V3 a passing pre-check continues the unchanged update flow", async (t) => {
  const f = updateFixture(t);
  const tarball = targetTarball(t, f.base);
  const before = tree(f.root, { directoryTimes: false });
  await installOysterunUpdate(updateArgs(f, tarball));
  const result = JSON.parse(readFileSync(join(f.base, "preparation.json"), "utf8"));
  assert.equal(result.status, "activation_pending_restart");
  assert.equal(result.configuration_status, "compatible");
  assert.equal(result.storage_migration_precheck.status, "passed");
  assert.deepEqual(result.storage_migration_precheck.unparsed_lifecycle_history, Object.keys(f.host.unparsed).sort());
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"), "utf8")).version, "1.6.0-beta.33501");
  assert.equal(resolveHostStorage(f.root).version, 1, "migration itself waits for the target's first start");
  const after = tree(f.root, { directoryTimes: false });
  for (const path of Object.keys(before).filter((path) => !path.startsWith(`operation_logs/continuity-${f.operationId}.json`)))
    assert.deepEqual(after[path], before[path], path);
});

test("V3 a migrating target without a pre-check fails closed; a v2 Host needs none", (t) => {
  const f = updateFixture(t);
  const pkg = join(f.base, "no-precheck");
  mkdirSync(pkg);
  writeAtomicJsonFile(join(pkg, "package.json"), { name: "oysterun", version: "1.6.0-beta.22", oysterun_storage_layout_version: 2 });
  const options = {
    identity: f.identity, childEnv: process.env, packageRoot: pkg, activePackageRoot: f.active,
    activeConfigDir: f.root, continuityPath: f.continuityPath, operationId: f.operationId,
  };
  assert.throws(() => verifyTargetStorageMigration(options), /provides no migration pre-check/);
  // The no-receipt installer mode stops no Host, so there is nothing to protect.
  assert.deepEqual(verifyTargetStorageMigration({ ...options, continuityPath: null }), { status: "skipped_without_host_operation" });
  migrate(f.root);
  assert.deepEqual(verifyTargetStorageMigration(options), { status: "not_required" });
  assert.equal(hostStoragePath(f.root, "config.json"), join(f.root, "config/host.json"));
});

// Production after the failed beta.22 start: a forward journal stopped at
// copy:operation_logs/continuity-<id>.json, no manifest, and beta.21 kept
// writing the legacy files. The retry must not adopt any earlier copy.
function messages(path) {
  const db = new Database(path, { readonly: true });
  try { return db.prepare("select id, body from messages order by id").all(); } finally { db.close(); }
}
function addMessage(path, body) {
  const db = new Database(path);
  try { db.prepare("insert into messages(body) values (?)").run(body); } finally { db.close(); }
}
test("V5 a partial migration retried after legacy writes ends with every v2 file equal to the current legacy source", (t) => {
  const root = fixture(t);
  const { id } = legacyHost(root);
  writeAtomicJsonFile(join(root, "config.json"), {
    port: PORT, dashboard_user: "owner", dashboard_password_hash: hashDashboardPassword("before"),
  });
  writeAtomicJsonFile(join(root, "config.debug.json"), { debug_fixture_provider_enabled: false });
  writeAtomicJsonFile(join(root, "desired-open-sessions.json"), { sessions: ["a"] });
  writeAtomicJsonFile(join(root, "session-tags.json"), { tags: { a: ["before"] } });
  mkdirSync(join(root, "matrix/media"), { recursive: true });
  writeFileSync(join(root, "matrix/media/old.bin"), "old media");
  mkdirSync(join(root, "transcripts"));
  writeFileSync(join(root, "transcripts/a.jsonl"), "{}\n");
  const homeserver = join(root, "matrix/homeserver.sqlite");
  const db = new Database(homeserver);
  db.exec("create table messages(id integer primary key, body text)");
  db.close();
  addMessage(homeserver, "before the failed update");
  const failAt = `copy:operation_logs/continuity-${id}.json`;
  assert.throws(
    () => migrateHostStorage(root, { assertQuiescent: quiet, binding, rebind: rebinder(root),
      checkpoint(phase) { if (phase === failAt) throw new Error("synthetic beta.22 start failure"); } }),
    /synthetic beta.22 start failure/
  );
  const partialJournal = JSON.parse(readFileSync(join(root, "state/migrations/storage-v2.json"), "utf8"));
  // P338: each copy is one progress record; the journal absorbs them when the migration resumes.
  const recorded = readFileSync(join(root, "state/migrations/storage-v2.progress.jsonl"), "utf8").trimEnd().split("\n")
    .map((line) => JSON.parse(line)).filter((record) => record.generation === partialJournal.generation).map((record) => record.file);
  const partial = { ...partialJournal, files: [...partialJournal.files, ...recorded] };
  assert.equal(partialJournal.phase, "prepare");
  assert.ok(recorded.includes(failAt.slice("copy:".length)));
  assert.equal(existsSync(join(root, "state/storage-layout.json")), false);
  // Like production, files sorting after the failing receipt were never copied.
  assert.equal(existsSync(join(root, "data/transcripts/a.jsonl")), false);
  for (const file of ["config.json", "desired-open-sessions.json", "matrix/homeserver.sqlite", "matrix/media/old.bin"])
    assert.ok(partial.files.includes(file), file);

  // beta.21 keeps running on the legacy layout.
  addMessage(homeserver, "written after the failed update");
  writeAtomicJsonFile(join(root, "config.json"), {
    port: PORT, dashboard_user: "owner", dashboard_password_hash: hashDashboardPassword("after"),
  });
  writeAtomicJsonFile(join(root, "config.debug.json"), { debug_fixture_provider_enabled: true });
  writeAtomicJsonFile(join(root, "session-tags.json"), { tags: { a: ["after"] } });
  rmSync(join(root, "desired-open-sessions.json"));
  rmSync(join(root, "matrix/media/old.bin"));
  writeFileSync(join(root, "transcripts/a.jsonl"), "{}\n{\"after\":true}\n");
  writeFileSync(join(root, "transcripts/b.jsonl"), "{\"new\":true}\n");

  const plan = planHostStorageMigration(root, { binding, rebind: rebinder(root) });
  assert.deepEqual(plan.stale_destinations, ["desired-open-sessions.json", "matrix/media/old.bin"]);
  const layout = migrate(root);
  assert.equal(layout.version, 2);
  assert.equal(layout.generation, partial.generation, "the interrupted generation is resumed");
  assert.deepEqual(messages(layout.path("matrix/homeserver.sqlite")).map((row) => row.body),
    ["before the failed update", "written after the failed update"]);
  for (const file of ["transcripts/a.jsonl", "transcripts/b.jsonl"])
    assert.deepEqual(readFileSync(layout.path(file)), readFileSync(join(root, file)), file);
  assert.deepEqual(JSON.parse(readFileSync(layout.path("session-tags.json"), "utf8")), { tags: { a: ["after"] } });
  const host = JSON.parse(readFileSync(layout.path("config.json"), "utf8"));
  assert.equal(host.port, PORT);
  assert.equal(Object.hasOwn(host, "dashboard_password_hash"), false);
  const dashboard = JSON.parse(readFileSync(join(root, "credentials/dashboard.json"), "utf8"));
  assert.ok(verifyDashboardPassword("after", dashboard.dashboard_password_hash));
  assert.deepEqual(JSON.parse(readFileSync(join(root, "config/debug.json"), "utf8")),
    { debug_fixture_provider_enabled: true });
  // A destination whose legacy source was deleted is never adopted as current data.
  for (const file of ["desired-open-sessions.json", "matrix/media/old.bin"])
    assert.equal(existsSync(layout.path(file)), false, file);
  const journal = JSON.parse(readFileSync(join(root, "state/migrations/storage-v2.json"), "utf8"));
  assert.deepEqual(Object.keys(journal.retired_stale_destinations).sort(), ["desired-open-sessions.json", "matrix/media/old.bin"]);
  for (const retained of Object.values(journal.retired_stale_destinations))
    assert.match(retained, new RegExp(`^credentials/migrations/storage-v2-retired-writes/${partial.generation}/`));
  assert.equal(readFileSync(join(root, journal.retired_stale_destinations["matrix/media/old.bin"]), "utf8"), "old media");
  assert.equal(journal.files.includes("desired-open-sessions.json"), false);
  // The resumed generation still reverses exactly.
  rollbackHostStorage(root, { assertQuiescent: quiet, binding, rebind: rebinder(root) });
  assert.deepEqual(messages(homeserver).length, 2);
  assert.equal(existsSync(join(root, "desired-open-sessions.json")), false);
});
