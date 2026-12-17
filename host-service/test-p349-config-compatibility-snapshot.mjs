// P349: the installer's config compatibility check snapshots only the files the
// target readConfig() reads (no databases or other Host data), stays isolated
// from the active Host storage, and gives the same result; lifecycle events no
// longer run a full log-retention pass each.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import vm from "node:vm";
import Database from "better-sqlite3";

const work = mkdtempSync(join(tmpdir(), "oysterun-p349-"));
process.env.OYSTERUN_CONFIG_DIR = join(work, "unused-default");
const { initializeHostStorage } = await import("./storage-migration.mjs");
const { HOST_STORAGE_FAMILIES, STORAGE_MANIFEST } = await import("./storage-layout.mjs");
const { snapshotHostConfigForCompatibility } = await import("./storage-snapshot.mjs");
const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const { verifyTargetConfigCompatibility } = await import("../tool_scripts/install_oysterun_update.mjs");
const { resolveNodeNpmRuntimeIdentity } = await import("./node-npm-runtime-identity.mjs");

const packageRoot = new URL("..", import.meta.url).pathname;
let fixtureCount = 0;

// A v2 Host storage with every storage family, including SQLite databases and
// small-file data folders.
async function v2Fixture() {
  const root = join(work, `v2-${(fixtureCount += 1)}`);
  process.env.OYSTERUN_CONFIG_DIR = root;
  const { writeConfig } = await import(`./config.mjs?p349=${fixtureCount}`);
  initializeHostStorage(root);
  writeConfig({
    default_browse_path: work,
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword("p349-password"),
  });
  for (const [legacy, relative] of Object.entries(HOST_STORAGE_FAMILIES)) {
    if (legacy === "config.json") continue;
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    if (!/\.[A-Za-z0-9]+$/.test(relative)) {
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "item.json"), "{}\n");
    } else if (target.endsWith(".sqlite")) {
      const db = new Database(target);
      db.exec("create table t(x); insert into t values (1)");
      db.close();
    } else {
      writeFileSync(target, target.endsWith(".jsonl") ? "" : "{}\n");
    }
  }
  process.env.OYSTERUN_CONFIG_DIR = join(work, "unused-default");
  return root;
}

function treeDigest(dir) {
  const hash = createHash("sha256");
  for (const name of readdirSync(dir, { recursive: true }).map(String).sort()) {
    const file = join(dir, name);
    const stat = statSync(file);
    hash.update(`${name}\0${stat.isFile() ? createHash("sha256").update(readFileSync(file)).digest("hex") : "dir"}\n`);
  }
  return hash.digest("hex");
}

function listFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((name) => statSync(join(dir, name)).isFile())
    .sort();
}

test("P349 v2 compatibility snapshot copies only the files readConfig reads", async () => {
  const root = await v2Fixture();
  const before = treeDigest(root);
  const destination = join(work, "snapshot-v2");
  const result = snapshotHostConfigForCompatibility(root, destination);
  assert.deepEqual(listFiles(destination), [
    "config/debug.json",
    "config/host.json",
    "credentials/cloud_identity.json",
    "credentials/dashboard.json",
    "runtime/host-runtime.json",
    STORAGE_MANIFEST,
  ].sort());
  assert.equal(result.files, 5);
  assert.equal(listFiles(destination).some((name) => name.endsWith(".sqlite") || name.startsWith("data/")), false);
  const manifest = JSON.parse(readFileSync(join(destination, STORAGE_MANIFEST), "utf8"));
  assert.equal(manifest.root, destination);
  assert.equal(manifest.host_binding, null);
  assert.equal(manifest.binding.scope, "compatibility_snapshot");
  assert.equal(treeDigest(root), before, "the active Host storage is not written");
});

test("P349 v1 compatibility snapshot copies only the legacy config files", () => {
  const root = join(work, "v1");
  mkdirSync(root, { recursive: true });
  for (const name of ["config.json", "config.debug.json", "cloud_identity.json", "session-history.json"])
    writeFileSync(join(root, name), "{}\n");
  const db = new Database(join(root, "oysterun.sqlite"));
  db.exec("create table t(x)");
  db.close();
  const destination = join(work, "snapshot-v1");
  snapshotHostConfigForCompatibility(root, destination);
  assert.deepEqual(listFiles(destination), ["cloud_identity.json", "config.debug.json", "config.json"]);
});

test("P349 compatibility snapshot still refuses to follow a storage symlink", async () => {
  const root = await v2Fixture();
  const debugFile = join(root, "config/debug.json");
  writeFileSync(join(work, "elsewhere.json"), "{}\n");
  const { rmSync } = await import("node:fs");
  rmSync(debugFile);
  symlinkSync(join(work, "elsewhere.json"), debugFile);
  assert.throws(
    () => snapshotHostConfigForCompatibility(root, join(work, "snapshot-symlink")),
    /cannot follow Host storage symlinks|Host storage path has an unsupported type/
  );
});

for (const compatible of [true, false]) {
  test(`P349 installer compatibility check on a ${compatible ? "compatible" : "incompatible"} config`, async () => {
    const root = await v2Fixture();
    if (!compatible) {
      const configFile = join(root, "config/host.json");
      writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, "utf8")), port: "not-a-port" }));
    }
    const before = treeDigest(root);
    const operationRoot = join(work, `operation-${fixtureCount}`);
    mkdirSync(operationRoot, { recursive: true });
    const run = () =>
      verifyTargetConfigCompatibility({
        identity: resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath }),
        packageRoot,
        activeConfigDir: root,
        operationRoot,
      });
    if (compatible) run();
    else assert.throws(run, /target package failed active Host config compatibility validation/);
    assert.equal(treeDigest(root), before, "the active Host storage is not written");
    assert.deepEqual(readdirSync(operationRoot), [], "the validation snapshot is removed");
  });
}

test("P349 lifecycle events run log retention at most once per interval", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const start = server.indexOf("const LIFECYCLE_LOG_RETENTION_MIN_INTERVAL_MS");
  const end = server.indexOf("function recordUpdateLifecycleDiagnostic(", start);
  assert.ok(start >= 0 && end > start);
  assert.match(
    server.slice(end, server.indexOf("\n}\n", end)),
    /retention = retainHostLogsForLifecycleEvent\(\)/
  );
  const context = { runs: 0, getConfigDir: () => "/fixture", retainCurrentHostLogs: () => { context.runs += 1; return { removed: 2 }; } };
  vm.createContext(context);
  vm.runInContext(`${server.slice(start, end)}; globalThis.retain = retainHostLogsForLifecycleEvent;`, context);
  const t0 = 1_000_000;
  assert.deepEqual({ ...context.retain(t0) }, { removed: 2 });
  for (let index = 1; index <= 30; index += 1) assert.equal(context.retain(t0 + index * 1000).removed, 0);
  assert.equal(context.runs, 1, "30 events within a minute run retention once");
  context.retain(t0 + 60_000);
  assert.equal(context.runs, 2, "retention runs again after the interval");
});
