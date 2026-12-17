// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  statSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import {
  resolveHostStorage,
  hostStoragePath,
  resolveCliProfilePath,
  STORAGE_MANIFEST,
} from "./storage-layout.mjs";
import {
  initializeHostStorage,
  migrateHostStorage,
  rollbackHostStorage,
} from "./storage-migration.mjs";
import { writeAtomicJsonFile, writeAtomicTextFile } from "./atomic-file.mjs";
import { hashDashboardPassword, verifyDashboardPassword } from "./dashboard-password.mjs";
import { withStorageLock, acquireStorageLock, hostStorageLockPath } from "./storage-lock.mjs";
const binding = {
  stack: "p299-fixture",
  port: 18799,
  host_role: "isolated_unit_fixture",
};
const quiet = () => {};
function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "oysterun-p299-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function legacy(root) {
  writeAtomicJsonFile(join(root, "config.json"), {
    port: 18799,
    dashboard_user: "synthetic",
    dashboard_password_hash: "synthetic-not-a-valid-grant",
    retained_obsolete: { keep: true },
  });
  writeAtomicJsonFile(join(root, "telegram-media-transactions.json"), {
    sent: { status: "sent" },
    pending: { status: "ambiguous_partial_commit" },
  });
  writeAtomicJsonFile(join(root, "cloud_identity.json"), {
    device_id: "synthetic",
    device_token: "synthetic-not-live",
  });
}
const migrate = (root, extra = {}) =>
  migrateHostStorage(root, { assertQuiescent: quiet, binding, ...extra });
for (const phase of ["copy:config.json", "before-commit", "after-commit"]) {
  test(`AT03/AT04 legacy plaintext dashboard credential is isolated through ${phase} retry and rollback`, t => {
    const root = fixture(t);
    const password = "synthetic legacy password";
    writeAtomicJsonFile(join(root, "config.json"), { port: 18799, dashboard_user: "fixture", dashboard_password: password });
    assert.throws(() => migrate(root, { checkpoint(at) { if (at === phase) throw new Error("synthetic crash"); } }), /synthetic crash/);
    const staged = readFileSync(join(root, "credentials/dashboard.json"), "utf8");
    assert.ok(!readFileSync(join(root, "config/host.json"), "utf8").includes(password));
    assert.ok(!staged.includes(password));
    assert.ok(verifyDashboardPassword(password, JSON.parse(staged).dashboard_password_hash));
    migrate(root);
    assert.equal(readFileSync(join(root, "credentials/dashboard.json"), "utf8"), staged);
    const latestPassword = "synthetic latest password";
    writeAtomicJsonFile(join(root, "credentials/dashboard.json"), { dashboard_user: "latest", dashboard_password_hash: hashDashboardPassword(latestPassword) });
    rollbackHostStorage(root, { assertQuiescent: quiet, binding });
    const legacyConfig = JSON.parse(readFileSync(join(root, "config.json")));
    assert.equal(legacyConfig.dashboard_password, undefined);
    assert.equal(legacyConfig.dashboard_user, "latest");
    assert.ok(verifyDashboardPassword(latestPassword, legacyConfig.dashboard_password_hash));
  });
}
test("AT01 legacy root and arbitrary basename retain root semantics", (t) => {
  const root = fixture(t);
  legacy(root);
  assert.equal(resolveHostStorage(root).root, root);
  assert.equal(hostStoragePath(root, "config.json"), join(root, "config.json"));
  assert.equal(
    hostStoragePath(root, "transcripts.db"),
    join(root, "transcripts.db")
  );
});
test("AT01 fresh manifest is sole authority even when a stale legacy file appears", (t) => {
  const root = fixture(t);
  const layout = initializeHostStorage(root, { binding });
  assert.equal(layout.version, 2);
  writeAtomicJsonFile(join(root, "config.json"), { stale: true });
  assert.equal(
    hostStoragePath(root, "config.json"),
    join(root, "config/host.json")
  );
  assert.equal(
    hostStoragePath(root, "transcripts"),
    join(root, "data/transcripts")
  );
  assert.equal(
    layout.path("config.json", { override: join(root, "external.json") }),
    join(root, "external.json")
  );
  assert.throws(() => layout.path("../escape"));
  assert.throws(() => layout.path("/escape"));
});
test("AT01 explicit profile override remains outside Host authority", (t) => {
  const home = fixture(t);
  mkdirSync(join(home, ".oysterun"));
  initializeHostStorage(join(home, ".oysterun"), { binding });
  assert.equal(
    resolveCliProfilePath({ OYSTERUN_CONFIG_DIR: "/unrelated" }, home),
    join(home, ".oysterun/credentials/cli-profiles.json")
  );
  assert.equal(
    resolveCliProfilePath(
      { OYSTERUN_CLI_PROFILE_PATH: join(home, "override") },
      home
    ),
    join(home, "override")
  );
});
test("AT01 unknown schema, root binding, and symlink are rejected", (t) => {
  const root = fixture(t);
  initializeHostStorage(root, { binding });
  const file = join(root, STORAGE_MANIFEST);
  const manifest = JSON.parse(readFileSync(file));
  writeAtomicJsonFile(file, { ...manifest, version: 99 });
  assert.throws(() => resolveHostStorage(root), /manifest/);
  writeAtomicJsonFile(file, { ...manifest, root: "/wrong" });
  assert.throws(() => resolveHostStorage(root), /manifest/);
  writeAtomicJsonFile(file, manifest);
  const link = join(root, "config/host.json");
  symlinkSync(join(root, "elsewhere"), link);
  assert.throws(() => hostStoragePath(root, "config.json"), /type/);
});
test("AT02 synthetic credential/config and transaction parity; unknown retained", (t) => {
  const root = fixture(t);
  legacy(root);
  writeAtomicTextFile(join(root, "transcripts.db"), "unknown");
  const before = readFileSync(join(root, "telegram-media-transactions.json"));
  const layout = migrate(root);
  const config = JSON.parse(readFileSync(layout.path("config.json")));
  assert.equal(config.dashboard_password_hash, undefined);
  assert.deepEqual(config.retained_obsolete, { keep: true });
  assert.equal(
    JSON.parse(readFileSync(join(root, "credentials/dashboard.json")))
      .dashboard_user,
    "synthetic"
  );
  assert.deepEqual(
    readFileSync(layout.path("telegram-media-transactions.json")),
    before
  );
  assert.equal(readFileSync(join(root, "transcripts.db"), "utf8"), "unknown");
  assert.equal(
    statSync(layout.path("cloud_identity.json")).mode & 0o777,
    0o600
  );
  assert.equal(statSync(join(root, "credentials")).mode & 0o777, 0o700);
});
test("AT02 stopped SQLite/WAL snapshot retains rows and blobs", (t) => {
  const root = fixture(t);
  legacy(root);
  const db = new Database(join(root, "oysterun.sqlite"));
  db.pragma("journal_mode = WAL");
  db.exec("create table events(id integer primary key, body blob)");
  const add = db.prepare("insert into events(body) values(?)");
  for (let n = 0; n < 300; n++) add.run(Buffer.from(`synthetic-${n}`));
  db.close();
  const layout = migrate(root);
  const next = new Database(layout.path("oysterun.sqlite"), { readonly: true });
  assert.equal(next.prepare("select count(*) as n from events").get().n, 300);
  assert.equal(
    next.prepare("pragma integrity_check").get().integrity_check,
    "ok"
  );
  next.close();
});
test("AT03 atomic writer creates a private file and rejects symlink overwrite", (t) => {
  const root = fixture(t);
  const target = join(root, "credentials/private.json");
  writeAtomicTextFile(target, "synthetic");
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.equal(statSync(join(root, "credentials")).mode & 0o777, 0o700);
  symlinkSync(target, join(root, "alias"));
  assert.throws(() => writeAtomicTextFile(join(root, "alias"), "replacement"));
  assert.equal(readFileSync(target, "utf8"), "synthetic");
});
test("AT03 active cross-process lock cannot be stolen", (t) => {
  const root = fixture(t);
  const lock = join(root, "writer.lock");
  withStorageLock(lock, () => {
    const module = new URL("./storage-lock.mjs", import.meta.url).href;
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {withStorageLock} from ${JSON.stringify(
          module
        )};withStorageLock(process.argv[1],()=>{});`,
        lock,
      ],
      { encoding: "utf8" }
    );
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /another writer/);
  });
  assert.equal(existsSync(lock), false);
});
for (const phase of [
  "prepare",
  "copy:cloud_identity.json",
  "copy:config.json",
  "rebind",
  "legacy-source-proof",
  "before-commit",
  "after-commit",
  "committed",
]) {
  test(`AT04 fault/retry at ${phase} keeps one authority`, (t) => {
    const root = fixture(t);
    legacy(root);
    assert.throws(
      () =>
        migrate(root, {
          checkpoint(at) {
            if (at === phase) throw new Error("synthetic crash");
          },
        }),
      /synthetic crash/
    );
    const committed = ["after-commit", "committed"].includes(phase);
    assert.equal(resolveHostStorage(root).version, committed ? 2 : 1);
    assert.equal(migrate(root).version, 2);
    assert.equal(
      JSON.parse(
        readFileSync(hostStoragePath(root, "telegram-media-transactions.json"))
      ).pending.status,
      "ambiguous_partial_commit"
    );
  });
}
test("AT04 migration refuses quiescence failure and conflicting destination", (t) => {
  const root = fixture(t);
  legacy(root);
  assert.throws(
    () =>
      migrate(root, {
        assertQuiescent() {
          throw new Error("writer running");
        },
      }),
    /writer running/
  );
  assert.equal(resolveHostStorage(root).version, 1);
  writeAtomicJsonFile(join(root, "config/host.json"), { unrelated: true });
  assert.throws(() => migrate(root), /Conflicting/);
  assert.equal(resolveHostStorage(root).version, 1);
});
test("AT07 rollback preserves latest writes and credential changes", (t) => {
  const root = fixture(t);
  legacy(root);
  const layout = migrate(root);
  writeAtomicJsonFile(layout.path("config.json"), {
    port: 18799,
    latest: "post-commit",
  });
  writeAtomicJsonFile(join(root, "credentials/dashboard.json"), {
    dashboard_user: "new-synthetic",
  });
  writeAtomicJsonFile(layout.path("session-history.json"), {
    latest_session: "post-commit",
  });
  assert.equal(
    rollbackHostStorage(root, { assertQuiescent: quiet, binding }).version,
    1
  );
  assert.equal(
    JSON.parse(readFileSync(join(root, "config.json"))).latest,
    "post-commit"
  );
  assert.equal(
    JSON.parse(readFileSync(join(root, "config.json"))).dashboard_user,
    "new-synthetic"
  );
  assert.equal(
    JSON.parse(readFileSync(join(root, "session-history.json"))).latest_session,
    "post-commit"
  );
  assert.equal(migrate(root).version, 2);
});
test("AT07 hash-bound continuity receipt requires coordinator conversion", (t) => {
  const root = fixture(t);
  legacy(root);
  writeAtomicJsonFile(join(root, "operation_logs/continuity-synthetic.json"), {
    hash_bound: true,
  });
  assert.throws(() => migrate(root), /verified coordinator rebind/);
  assert.equal(resolveHostStorage(root).version, 1);
});
test("AT03 runtime config merges private grant while raw settings omit it", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "browser-root"));
  const configUrl = new URL("./config.mjs", import.meta.url).href;
  const script = `import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {join} from 'node:path';import {writeConfig,readConfig,readRawConfigSource,getConfigDir,getConfigPath,readDashboardCredentials} from ${JSON.stringify(
    configUrl
  )};writeConfig({port:18799,dashboard_user:'synthetic-user',dashboard_password_hash:null});assert.equal(getConfigDir(),process.env.OYSTERUN_CONFIG_DIR);assert.equal(getConfigPath(),join(getConfigDir(),'config/host.json'));assert.equal(readConfig().dashboard_user,'synthetic-user');assert.equal(readRawConfigSource().dashboard_user,undefined);assert.equal(readDashboardCredentials().dashboard_user,'synthetic-user');writeConfig({display_name:'Updated synthetic'});assert.equal(readConfig().dashboard_user,'synthetic-user');assert.equal(readConfig().display_name,'Updated synthetic');`;
  const env = {
    ...process.env,
    OYSTERUN_CONFIG_DIR: root,
    OYSTERUN_DEFAULT_BROWSE_PATH: join(root, "browser-root"),
  };
  for (const key of [
    "OYSTERUN_PORT",
    "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH",
    "OYSTERUN_HOST_ORIGIN",
    "OYSTERUN_CAPABILITY_TOKEN",
  ])
    delete env[key];
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { env, encoding: "utf8" }
  );
  assert.equal(child.status, 0, child.stderr);
});
test("AT10 log retention excludes active, evidence, unknown and state neighbors", async (t) => {
  const { retainHostLogs } = await import("./log-retention.mjs");
  const root = fixture(t);
  for (const file of [
    "logs/oysterun-host.log",
    "logs/oysterun-host.log.old",
    "logs/operations/oysterun-update-evidence.log",
    "logs/manual.json",
    "state/pending.json",
  ])
    writeAtomicTextFile(join(root, file), "synthetic");
  const result = retainHostLogs(join(root, "logs"), {
    activePaths: [join(root, "logs/oysterun-host.log")],
    evidencePaths: [join(root, "logs/operations/oysterun-update-evidence.log")],
    pendingOperationPaths: [],
    maxBytes: 1,
    remove: true,
  });
  assert.equal(result.removed, 1);
  assert.equal(existsSync(join(root, "logs/oysterun-host.log.old")), false);
  assert.equal(existsSync(join(root, "state/pending.json")), true);
  assert.equal(existsSync(join(root, "logs/manual.json")), true);
  assert.equal(result.protectedCount, 2);
});
test("P477 service-control logs are removed only by age, never by the size budget", async (t) => {
  const { retainHostLogs, HOST_LOG_MAX_AGE_MS } = await import("./log-retention.mjs");
  const root = fixture(t);
  const logs = join(root, "logs");
  const control = join(logs, "service-control.jsonl");
  const rotated = join(logs, "service-control.jsonl.old");
  const ordinary = join(logs, "oysterun-host.log.old");
  writeAtomicTextFile(control, "x".repeat(100));
  writeAtomicTextFile(rotated, "x".repeat(100));
  writeAtomicTextFile(ordinary, "12345");
  const ownership = { activePaths: [], evidencePaths: [], pendingOperationPaths: [] };

  const notCounted = retainHostLogs(logs, { ...ownership, maxBytes: 10, remove: true });
  assert.equal(notCounted.removed, 0, "service-control bytes must not push other logs out");
  assert.equal(notCounted.retainedBytes, 5);
  assert.equal(notCounted.overBudget, false);

  const overBudget = retainHostLogs(logs, { ...ownership, maxBytes: 1, remove: true });
  assert.deepEqual(overBudget.candidates, [{ path: "oysterun-host.log.old", bytes: 5 }]);
  assert.equal(existsSync(ordinary), false);
  assert.equal(existsSync(control), true);
  assert.equal(existsSync(rotated), true);

  const expired = retainHostLogs(logs, {
    ...ownership,
    now: Date.now() + HOST_LOG_MAX_AGE_MS + 60_000,
    remove: true,
  });
  assert.equal(expired.removed, 2);
  assert.equal(existsSync(control), false);
  assert.equal(existsSync(rotated), false);
});
test("AT02 references move in structured JSON and database content without changing message text", (t) => {
  const root = fixture(t);
  legacy(root);
  const saved = join(root, "uploads/synthetic/file.txt");
  writeAtomicTextFile(saved, "synthetic bytes");
  writeAtomicJsonFile(join(root, "session-history.json"), [
    { saved_path: saved, body: saved, agent_folder: root },
  ]);
  const db = new Database(join(root, "oysterun.sqlite"));
  db.exec("create table events(id integer primary key, content_json text)");
  db.prepare("insert into events values(?,?)").run(
    1,
    JSON.stringify({ file: { saved_path: saved }, body: saved })
  );
  db.close();
  const layout = migrate(root);
  const record = JSON.parse(
    readFileSync(layout.path("session-history.json"))
  )[0];
  assert.equal(
    record.saved_path,
    join(root, "data/uploads/synthetic/file.txt")
  );
  assert.equal(record.body, saved);
  assert.equal(record.agent_folder, root);
  const next = new Database(layout.path("oysterun.sqlite"));
  const value = JSON.parse(
    next.prepare("select content_json from events").get().content_json
  );
  next.close();
  assert.equal(value.file.saved_path, record.saved_path);
  assert.equal(value.body, saved);
  assert.equal(readFileSync(record.saved_path, "utf8"), "synthetic bytes");
  rollbackHostStorage(root, { assertQuiescent: quiet, binding });
  assert.equal(
    JSON.parse(readFileSync(join(root, "session-history.json")))[0].saved_path,
    saved
  );
});
test("AT06 complete private sandbox includes split credentials, manifest and a live-WAL-consistent DB", async (t) => {
  const { snapshotHostStorage } = await import("./storage-snapshot.mjs");
  const root = fixture(t);
  legacy(root);
  const layout = migrate(root);
  const db = new Database(layout.path("oysterun.sqlite"));
  db.pragma("journal_mode=WAL");
  db.exec("create table messages(id integer primary key, body text)");
  db.prepare("insert into messages(body) values(?)").run("synthetic");
  const target = join(fixture(t), "snapshot");
  snapshotHostStorage(root, target);
  db.close();
  assert.equal(resolveHostStorage(target).version, 2);
  assert.equal(
    JSON.parse(readFileSync(join(target, "credentials/dashboard.json")))
      .dashboard_user,
    "synthetic"
  );
  const snapshot = new Database(hostStoragePath(target, "oysterun.sqlite"), {
    readonly: true,
  });
  assert.equal(
    snapshot.prepare("select count(*) as n from messages").get().n,
    1
  );
  snapshot.close();
  assert.equal(
    statSync(hostStoragePath(target, "oysterun.sqlite")).mode & 0o777,
    0o600
  );
});
test("AT06 pre-Node shell selects legacy/v2 authority and rejects corrupt manifest", (t) => {
  const root = fixture(t);
  legacy(root);
  const shell = new URL(
    "../tool_scripts/oysterun_setup_input.sh",
    import.meta.url
  ).pathname;
  const run = () =>
    spawnSync(
      "/bin/bash",
      [
        "--noprofile",
        "--norc",
        "-c",
        'source "$1"; setup_storage_paths "$2" || exit; printf "%s\\n%s\\n" "$SETUP_CONFIG_PATH" "$SETUP_DASHBOARD_PATH"',
        "--",
        shell,
        root,
      ],
      { encoding: "utf8" }
    );
  assert.equal(run().stdout.trim().split("\n")[0], join(root, "config.json"));
  migrate(root);
  const observed = run();
  assert.equal(observed.status, 0, observed.stderr);
  assert.deepEqual(observed.stdout.trim().split("\n"), [
    join(root, "config/host.json"),
    join(root, "credentials/dashboard.json"),
  ]);
  writeAtomicJsonFile(join(root, STORAGE_MANIFEST), { version: 999 });
  assert.notEqual(run().status, 0);
});
test("AT03 legacy inline Cloud aliases and debug keys split before manifest commit", (t) => {
  const root = fixture(t);
  writeAtomicJsonFile(join(root, "config.json"), {
    port: 18799,
    dashboard_user: "synthetic",
    host_id: "synthetic-id",
    host_credential: "synthetic-credential",
    debug_host_artifact_writes_enabled: true,
    unknown_setting: { preserved: true },
  });
  const layout = migrate(root);
  const raw = JSON.parse(readFileSync(layout.path("config.json")));
  assert.equal(raw.host_credential, undefined);
  assert.equal(raw.host_id, undefined);
  assert.equal(raw.debug_host_artifact_writes_enabled, undefined);
  assert.deepEqual(raw.unknown_setting, { preserved: true });
  assert.equal(
    JSON.parse(readFileSync(layout.path("cloud_identity.json"))).device_token,
    "synthetic-credential"
  );
  assert.equal(
    JSON.parse(readFileSync(layout.path("config.debug.json")))
      .debug_host_artifact_writes_enabled,
    true
  );
});
test("AT07 rollback includes new operation files and binary uploads created after commit", (t) => {
  const root = fixture(t);
  legacy(root);
  const layout = migrate(root);
  writeAtomicJsonFile(
    layout.path("operation_logs/oysterun-update-post-commit-preparation.json"),
    { result: "synthetic" }
  );
  writeAtomicTextFile(
    layout.path("uploads/fixture/invalid.json"),
    "binary-not-json"
  );
  rollbackHostStorage(root, { assertQuiescent: quiet, binding });
  assert.equal(
    JSON.parse(
      readFileSync(
        join(
          root,
          "operation_logs/oysterun-update-post-commit-preparation.json"
        )
      )
    ).result,
    "synthetic"
  );
  assert.equal(
    readFileSync(join(root, "uploads/fixture/invalid.json"), "utf8"),
    "binary-not-json"
  );
});
test("AT04 committed generation resumes unfinished service/reference finalization", (t) => {
  const root = fixture(t);
  legacy(root);
  let calls = 0;
  assert.throws(
    () =>
      migrate(root, {
        finalize() {
          calls++;
          throw new Error("synthetic definition fault");
        },
      }),
    /definition fault/
  );
  assert.equal(resolveHostStorage(root).version, 2);
  assert.equal(
    JSON.parse(readFileSync(join(root, "state/migrations/storage-v2.json")))
      .phase,
    "rebind"
  );
  migrate(root, {
    finalize() {
      calls++;
    },
  });
  assert.equal(calls, 2);
  assert.equal(
    JSON.parse(readFileSync(join(root, "state/migrations/storage-v2.json")))
      .phase,
    "committed"
  );
  migrate(root, {
    finalize() {
      throw new Error("should not rerun");
    },
  });
});
test("AT07 canonical lifecycle resolves an exact offline custom root with pinned Node/npm", async (t) => {
  const { resolveStorageLifecycleBinding } = await import(
    "./storage-lifecycle.mjs"
  );
  const { resolveNodeNpmRuntimeIdentity, writeNodeNpmRuntimeIdentity } =
    await import("./node-npm-runtime-identity.mjs");
  const base = fixture(t),
    root = join(base, "stacks/p299-offline/host");
  mkdirSync(root, { recursive: true });
  writeAtomicJsonFile(join(root, "config.json"), { port: 18799 });
  const env = {
    ...process.env,
    OYSTERUN_NODE_BIN: process.execPath,
    OYSTERUN_STACKS_DIR: join(base, "stacks"),
  };
  for (const key of [
    "OYSTERUN_BOOTSTRAP_NODE_BIN",
    "OYSTERUN_NPM_CLI",
    "OYSTERUN_NODE_NPM_IDENTITY_PATH",
    "OYSTERUN_NODE_NPM_IDENTITY_DIGEST",
    "OYSTERUN_ROUTEC_STACK_ROOT",
    "OYSTERUN_ROUTEC_STACK_NAME",
  ])
    delete env[key];
  const identity = resolveNodeNpmRuntimeIdentity({
    nodeBin: process.execPath,
    env,
  });
  writeNodeNpmRuntimeIdentity(root, identity);
  const bound = resolveStorageLifecycleBinding({
    root,
    stack: "p299-offline",
    port: 18799,
    serviceLabel: "com.oysterun.host.p299-offline",
    env,
  });
  assert.equal(bound.root, root);
  assert.equal(bound.stack_root, join(base, "stacks/p299-offline"));
  assert.equal(bound.port, 18799);
  assert.throws(
    () =>
      resolveStorageLifecycleBinding({
        root,
        stack: "p299-offline",
        port: 18800,
        serviceLabel: bound.service_label,
        env,
      }),
    /differs/
  );
});
test("AT10 migrated FRPC cache retains executable mode and explicit content", (t) => {
  const root = fixture(t);
  legacy(root);
  writeAtomicTextFile(join(root, "frp/0.70.1/frpc"), "synthetic executable");
  const layout = migrate(root);
  assert.equal(statSync(layout.path("frp/0.70.1/frpc")).mode & 0o777, 0o755);
  assert.equal(statSync(join(root, "frp/0.70.1/frpc")).mode & 0o777, 0o755);
});
for (const serviceFault of [
  null,
  "service-source-snapshot",
  "service-plan",
  "service-definition",
  "service-receipt",
  "service-authority",
])
  test(`AT04/AT07 service definition interruption ${
    serviceFault || "none"
  } preserves baseline and exact reverse`, async (t) => {
    const { prepareContinuity, readContinuity, continuityDigest } =
      await import("./lifecycle-continuity.mjs");
    const { createContinuityStorageRebinder } = await import(
      "./storage-continuity.mjs"
    );
    const { renderServiceDefinition } = await import(
      "./service-definition-migration.mjs"
    );
    const {
      finalizeHostStorageServiceBinding,
      reverseHostStorageServiceBinding,
    } = await import("./storage-service-binding.mjs");
    const root = fixture(t);
    legacy(root);
    const home = fixture(t),
      packageRoot = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
    const targetBinding = {
      ...binding,
      service_label: "com.oysterun.host.p299-fixture",
      package_root: packageRoot,
    };
    const definition = join(
      home,
      "Library/LaunchAgents",
      `${targetBinding.service_label}.plist`
    );
    mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
    const bundle = {
      schema_version: 1,
      artifact: {
        package_root: packageRoot,
        package_realpath: packageRoot,
        package_version: "1.0.0",
        integrity_sha256: "b".repeat(64),
      },
      host: {
        launch_domain: "gui/501",
        user: "synthetic",
        stack_name: binding.stack,
        port: binding.port,
        config_dir: root,
        stack_root: root,
        log_dir: join(root, "logs"),
        host_log: join(root, "logs/host.log"),
        service_label: targetBinding.service_label,
        stack_kind: "custom",
        production: false,
      },
      runtime: {
        node_path: "/opt/task/node",
        node_realpath: "/opt/task/node",
        node_version: "v22.23.3",
        node_abi: "127",
        npm_cli_path: "/opt/task/npm-cli.js",
        npm_cli_realpath: "/opt/task/npm-cli.js",
        npm_version: "10.9.3",
        platform: "darwin",
        architecture: "arm64",
        toolchain_identity_digest: "a".repeat(64),
      },
      update: {
        registry_authority: "installed_package",
        registry_url: null,
        state_path: null,
      },
      provider_resolution: {
        path_entries: ["/usr/bin", "/bin", "/usr/sbin", "/sbin"],
        environment: {},
      },
      version_owned: {
        environment: {},
        top_level: {},
        run_at_load: true,
        keep_alive: true,
        throttle_interval: 10,
      },
    };
    const original = renderServiceDefinition(bundle);
    writeFileSync(definition, original.bytes, { mode: 0o644 });
    const path = join(root, "operation_logs/continuity-fixture.json");
    prepareContinuity({
      path,
      operationId: "fixture",
      transactionKind: "restart_only",
      source: {
        version: "1.0.0",
        runtime_identity_digest: "a".repeat(64),
        service_definition_sha256: original.sha256,
      },
      target: {
        version: "1.0.0",
        runtime_identity_digest: "a".repeat(64),
        service_definition_sha256: original.sha256,
      },
      baseline: {
        captured_at: new Date().toISOString(),
        host: {
          pid: 999999,
          port: binding.port,
          stack: binding.stack,
          config_dir: root,
          service_definition_sha256: original.sha256,
        },
        sessions: [],
      },
    });
    const baselineDigest = readContinuity(path, "fixture").baseline_digest;
    const prospective = {
      ...bundle,
      runtime: {
        ...bundle.runtime,
        identity_path: join(
          root,
          "state/installation/node-npm-runtime-identity.json"
        ),
      },
    };
    let serviceFaultPending = Boolean(serviceFault);
    const finalize = (context) =>
      finalizeHostStorageServiceBinding(
        { ...context, binding: targetBinding },
        {
          platform: "darwin",
          homeDir: home,
          verifyIdentity: () => ({}),
          buildBundle: () => prospective,
          checkpoint(at) {
            if (serviceFaultPending && at === serviceFault) {
              serviceFaultPending = false;
              throw new Error("synthetic service interruption");
            }
          },
        }
      );
    const rebind = createContinuityStorageRebinder(root, targetBinding);
    const migrationOptions = {
      assertQuiescent: quiet,
      binding: targetBinding,
      rebind,
      finalize,
    };
    if (serviceFault) {
      assert.throws(
        () => migrateHostStorage(root, migrationOptions),
        /synthetic service interruption/
      );
      assert.equal(resolveHostStorage(root).version, 2);
    }
    const layout = migrateHostStorage(root, migrationOptions);
    const migrated = readContinuity(path, "fixture");
    assert.equal(migrated.baseline_digest, baselineDigest);
    assert.equal(
      migrated.target.service_definition_sha256,
      continuityDigest(readFileSync(definition))
    );
    assert.notEqual(migrated.target.service_definition_sha256, original.sha256);
    assert.match(
      readFileSync(definition, "utf8"),
      /state\/installation\/node-npm-runtime-identity.json/
    );
    rollbackHostStorage(root, {
      assertQuiescent: quiet,
      binding: targetBinding,
      rebind,
      finalizeReverse: reverseHostStorageServiceBinding,
    });
    assert.deepEqual(readFileSync(definition), Buffer.from(original.bytes));
    assert.equal(
      readContinuity(path, "fixture").target.service_definition_sha256,
      original.sha256
    );
  });
test("AT03 standalone user CLI profiles migrate under their own root without mutating an existing Host", async (t) => {
  const { prepareGlobalCliProfileStorage } = await import(
    "./cli-profile-storage.mjs"
  );
  const home = fixture(t),
    root = join(home, ".oysterun");
  mkdirSync(root);
  writeAtomicJsonFile(join(root, "cli-profiles.json"), {
    profiles: {
      a: { token: "synthetic-not-live" },
      b: { token: "another-synthetic" },
    },
  });
  prepareGlobalCliProfileStorage({}, home);
  assert.equal(resolveHostStorage(root).version, 2);
  assert.equal(
    JSON.parse(readFileSync(join(root, "credentials/cli-profiles.json")))
      .profiles.b.token,
    "another-synthetic"
  );
  const hostHome = fixture(t),
    hostRoot = join(hostHome, ".oysterun");
  mkdirSync(hostRoot);
  legacy(hostRoot);
  writeAtomicJsonFile(join(hostRoot, "cli-profiles.json"), { profiles: {} });
  const before = readFileSync(join(hostRoot, "config.json"));
  prepareGlobalCliProfileStorage({}, hostHome);
  assert.equal(resolveHostStorage(hostRoot).version, 1);
  assert.deepEqual(readFileSync(join(hostRoot, "config.json")), before);
});
test("AT07 retained v1 package recovery gets latest data before the package exchange", async (t) => {
  const { reverseStorageForRetainedSource } = await import(
    "./storage-lifecycle.mjs"
  );
  const root = fixture(t),
    source = fixture(t);
  legacy(root);
  writeAtomicJsonFile(join(source, "package.json"), {
    name: "oysterun",
    version: "old-synthetic",
  });
  const own = {
    root,
    stack: "p299-fixture",
    port: 18799,
    service_label: "com.oysterun.host.p299-fixture",
    stack_root: root,
    package_root: new URL("..", import.meta.url).pathname.replace(/\/$/, ""),
  };
  const layout = migrateHostStorage(root, {
    binding: own,
    assertQuiescent: quiet,
  });
  writeAtomicJsonFile(layout.path("config.json"), {
    port: 18799,
    latest: "new-after-commit",
  });
  const options = {
    root,
    stack: own.stack,
    port: own.port,
    serviceLabel: own.service_label,
    sourcePackageRoot: source,
  };
  const result = reverseStorageForRetainedSource(options, {
    inspect: () => own,
    assertQuiescent: quiet,
    reverseService: quiet,
  });
  assert.equal(result.version, 1);
  assert.equal(
    JSON.parse(readFileSync(join(root, "config.json"))).latest,
    "new-after-commit"
  );
  writeAtomicJsonFile(join(root, "config.json"), {
    port: 18799,
    latest: "written-by-v1",
    dashboard_user: "updated-v1",
  });
  const forward = migrateHostStorage(root, {
    binding: own,
    assertQuiescent: quiet,
  });
  assert.notEqual(forward.generation, layout.generation);
  assert.equal(
    JSON.parse(readFileSync(forward.path("config.json"))).latest,
    "written-by-v1"
  );
  assert.equal(
    JSON.parse(readFileSync(join(root, "credentials/dashboard.json")))
      .dashboard_user,
    "updated-v1"
  );
});
test("AT02 JSON-looking message/search text is content and is never rewritten as a reference envelope", (t) => {
  const root = fixture(t);
  legacy(root);
  const body = JSON.stringify({ saved_path: join(root, "uploads/example") });
  const db = new Database(join(root, "oysterun.sqlite"));
  db.exec(
    "create table messages(id integer primary key, body text, search_text text, metadata_json text)"
  );
  db.prepare("insert into messages values(?,?,?,?)").run(
    1,
    body,
    body,
    JSON.stringify({ saved_path: join(root, "uploads/example") })
  );
  db.close();
  const layout = migrate(root),
    next = new Database(layout.path("oysterun.sqlite"));
  const row = next.prepare("select * from messages").get();
  next.close();
  assert.equal(row.body, body);
  assert.equal(row.search_text, body);
  assert.equal(
    JSON.parse(row.metadata_json).saved_path,
    join(root, "data/uploads/example")
  );
});

for (const boundary of [
  "reverse-prepared",
  "before-reverse-commit",
  "reverse-service-finalized",
  "after-reverse-commit",
]) {
  test(`AT04 latest-write reverse crash/retry at ${boundary}`, (t) => {
    const root = fixture(t);
    legacy(root);
    migrate(root);
    writeAtomicJsonFile(hostStoragePath(root, "config.json"), {
      port: 18799,
      latest: "after-forward",
    });
    assert.throws(
      () =>
        rollbackHostStorage(root, {
          binding,
          assertQuiescent: quiet,
          checkpoint(at) {
            if (at === boundary) throw new Error("reverse crash");
          },
        }),
      /reverse crash/
    );
    if (resolveHostStorage(root).version === 2)
      rollbackHostStorage(root, { binding, assertQuiescent: quiet });
    assert.equal(
      JSON.parse(readFileSync(join(root, "config.json"))).latest,
      "after-forward"
    );
    assert.equal(migrate(root).version, 2);
    assert.equal(
      JSON.parse(readFileSync(hostStoragePath(root, "config.json"))).latest,
      "after-forward"
    );
  });
}

test("AT10 routine retention derives active/evidence ownership and keeps state; existing download is allowlisted", async (t) => {
  const { retainCurrentHostLogs } = await import("./log-retention.mjs");
  const {
    collectLifecycleDownload,
    appendLifecycleDiagnostic,
    createLifecycleDiagnosticSummary,
  } = await import("./lifecycle-diagnostics.mjs");
  const root = fixture(t);
  initializeHostStorage(root, { binding });
  for (const name of ["old", "pending", "active"])
    writeAtomicTextFile(
      join(root, `logs/operations/oysterun-update-${name}.log`),
      "synthetic"
    );
  writeAtomicJsonFile(hostStoragePath(root, "update-operation-state.json"), {
    operation_id: "pending",
  });
  writeAtomicJsonFile(
    hostStoragePath(root, "operation_logs", "continuity-pending.json"),
    {
      operation_id: "pending",
      state: "RECOVERY_REQUIRED",
      probe_token: "DO-NOT-EXPORT",
      retained_files: {},
    }
  );
  appendLifecycleDiagnostic({
    configDir: root,
    operationId: "pending",
    summary: createLifecycleDiagnosticSummary({ attemptId: "one" }),
    event: {
      component: "test",
      stage: "recovery",
      check: "synthetic",
      result: "failed",
      code: "pending",
      detail: { message: "token=DO-NOT-EXPORT" },
    },
  });
  const outcome = retainCurrentHostLogs(root, {
    now: Date.now() + 8 * 24 * 60 * 60 * 1000,
    inspectOpen: () => [
      join(root, "logs/operations/oysterun-update-active.log"),
    ],
  });
  assert.equal(outcome.removed, 1);
  assert.equal(
    existsSync(join(root, "logs/operations/oysterun-update-pending.log")),
    true
  );
  assert.equal(
    existsSync(hostStoragePath(root, "update-operation-state.json")),
    true
  );
  const result = collectLifecycleDownload(root, "pending");
  assert.equal(result.events.length, 1);
  assert.equal(result.receipt.state, "RECOVERY_REQUIRED");
  assert.doesNotMatch(JSON.stringify(result), /DO-NOT-EXPORT|token=/);
});

test("AT03 migration rejects a redirected destination or legacy family before touching its outside target", (t) => {
  for (const family of ["credentials", "uploads"]) {
    const root = fixture(t),
      outside = fixture(t);
    legacy(root);
    writeAtomicTextFile(join(outside, "sentinel"), "unchanged");
    symlinkSync(outside, join(root, family));
    assert.throws(() => migrate(root), /canonical|unsupported|Symlink/);
    assert.equal(readFileSync(join(outside, "sentinel"), "utf8"), "unchanged");
    assert.equal(existsSync(join(root, STORAGE_MANIFEST)), false);
  }
});

test("AT03/AT04 failed private replacement preserves previous bytes and removes its own staging", (t) => {
  const root = fixture(t),
    path = join(root, "credentials/private.json");
  writeAtomicTextFile(path, "previous");
  for (const code of ["ENOSPC", "EACCES"]) {
    assert.throws(
      () =>
        writeAtomicTextFile(path, "new", "utf8", {
          replace() {
            throw Object.assign(new Error("synthetic IO fault"), { code });
          },
        }),
      /synthetic IO fault/
    );
    assert.equal(readFileSync(path, "utf8"), "previous");
    assert.equal(statSync(path).mode & 0o777, 0o600);
  }
});

test("AT04 space preflight refuses before copying any family and retries with legacy bytes intact", async (t) => {
  const fs = await import("node:fs"),
    { syncBuiltinESMExports } = await import("node:module");
  const root = fixture(t);
  legacy(root);
  const before = readFileSync(join(root, "config.json"));
  const original = fs.default.statfsSync;
  fs.default.statfsSync = () => ({ bavail: 0n, bsize: 4096n });
  syncBuiltinESMExports();
  try {
    assert.throws(() => migrate(root), /Insufficient free space/);
  } finally {
    fs.default.statfsSync = original;
    syncBuiltinESMExports();
  }
  assert.equal(resolveHostStorage(root).version, 1);
  assert.deepEqual(readFileSync(join(root, "config.json")), before);
  assert.equal(
    existsSync(join(root, "credentials/cloud_identity.json")),
    false
  );
  assert.equal(migrate(root).version, 2);
});

test("AT04/AT07 uncooperative writes to retired legacy files remain private evidence and never override latest authority", (t) => {
  const root = fixture(t);
  legacy(root);
  migrate(root);
  writeAtomicJsonFile(join(root, "config.json"), {
    port: 18799,
    unexpected_legacy_write: "synthetic-retired-writer",
  });
  writeAtomicJsonFile(hostStoragePath(root, "config.json"), {
    port: 18799,
    authoritative_latest: "synthetic-current-writer",
  });
  rollbackHostStorage(root, { binding, assertQuiescent: quiet });
  const latest = JSON.parse(readFileSync(join(root, "config.json")));
  assert.equal(latest.authoritative_latest, "synthetic-current-writer");
  assert.equal(latest.unexpected_legacy_write, undefined);
  const journal = JSON.parse(
    readFileSync(join(root, "state/migrations/storage-v2.json"))
  );
  const retained = journal.legacy_anomalies["config.json"];
  assert.equal(retained.length, 1);
  const archived = join(root, retained[0]);
  assert.equal(statSync(archived).mode & 0o777, 0o600);
  assert.equal(
    JSON.parse(readFileSync(archived)).unexpected_legacy_write,
    "synthetic-retired-writer"
  );
  migrate(root);
  assert.equal(
    JSON.parse(readFileSync(hostStoragePath(root, "config.json")))
      .authoritative_latest,
    "synthetic-current-writer"
  );
  assert.equal(existsSync(archived), true);
});

test("AT04/AT07 forward migration after rollback retires stale writes to the rolled-back generation instead of failing", (t) => {
  const root = fixture(t);
  legacy(root);
  mkdirSync(join(root, "operation_logs"), { recursive: true, mode: 0o700 });
  migrate(root);
  // A lifecycle runner that resolved its log before rollback keeps appending
  // to the retired v2 path after the reverse projection.
  const v2Log = hostStoragePath(root, "operation_logs", "oysterun-continuity-recovery-op.log");
  writeAtomicTextFile(v2Log, "stop completed\n");
  rollbackHostStorage(root, { binding, assertQuiescent: quiet });
  const v1Log = join(root, "operation_logs/oysterun-continuity-recovery-op.log");
  assert.equal(readFileSync(v1Log, "utf8"), "stop completed\n");
  writeAtomicTextFile(v2Log, "stop completed\nstart completed\n");
  migrate(root);
  assert.equal(resolveHostStorage(root).version, 2);
  assert.equal(readFileSync(hostStoragePath(root, "operation_logs", "oysterun-continuity-recovery-op.log"), "utf8"), "stop completed\n");
  const journal = JSON.parse(readFileSync(join(root, "state/migrations/storage-v2.json")));
  const retained = journal.retired_destination_writes["operation_logs/oysterun-continuity-recovery-op.log"];
  assert.equal(retained.length, 1);
  assert.match(retained[0], /^credentials\/migrations\/storage-v2-retired-writes\//);
  assert.equal(statSync(join(root, retained[0])).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(root, retained[0]), "utf8"), "stop completed\nstart completed\n");
});

test("AT04 forward migration after rollback still fails closed on a destination the rolled-back generation never owned", (t) => {
  const root = fixture(t);
  legacy(root);
  migrate(root);
  rollbackHostStorage(root, { binding, assertQuiescent: quiet });
  mkdirSync(join(root, "operation_logs"), { recursive: true, mode: 0o700 });
  writeAtomicTextFile(join(root, "operation_logs/oysterun-update-new.log"), "v1 bytes\n");
  mkdirSync(join(root, "logs/operations"), { recursive: true, mode: 0o700 });
  writeAtomicTextFile(join(root, "logs/operations/oysterun-update-new.log"), "unrelated bytes\n");
  assert.throws(() => migrate(root), /Conflicting Host storage destination/);
  assert.equal(resolveHostStorage(root).version, 1);
  assert.equal(readFileSync(join(root, "logs/operations/oysterun-update-new.log"), "utf8"), "unrelated bytes\n");
});

test("AT01/AT07 rollback leaves a provider-owned short socket at its KEEP path", async (t) => {
  const { createServer } = await import("node:net");
  const root = realpathSync(mkdtempSync("/tmp/p299-socket-")),
    server = createServer();
  t.after(async () => {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  legacy(root);
  migrate(root);
  mkdirSync(join(root, "runtime"), { recursive: true, mode: 0o700 });
  const path = join(root, "runtime/grok-leader.sock");
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  const before = statSync(path).ino;
  rollbackHostStorage(root, { binding, assertQuiescent: quiet });
  assert.equal(statSync(path).ino, before);
  assert.equal(server.listening, true);
});

test("AT01/AT06 pre-Node and Node reject bad root/state/aliases and agree on JSON numeric schema", (t) => {
  const root = fixture(t);
  initializeHostStorage(root, { binding });
  const shell = (path, linux = false, uid = process.getuid()) =>
    spawnSync(
      "/bin/bash",
      [
        "-c",
        `${
          linux ? "uname(){ echo Linux; }; " : ""
        }source "$1"; setup_storage_version "$2" "$3"`,
        "p299-parser",
        new URL("../tool_scripts/oysterun_setup_input.sh", import.meta.url)
          .pathname,
        path,
        String(uid),
      ],
      { encoding: "utf8" }
    );
  const manifestPath = join(root, STORAGE_MANIFEST);
  writeFileSync(
    manifestPath,
    readFileSync(manifestPath, "utf8").replace(
      '"version": 2,',
      '"version": 2.0,'
    )
  );
  assert.equal(resolveHostStorage(root).version, 2);
  assert.equal(shell(root).status, 0);
  assert.equal(shell(root, true).status, 0);
  assert.notEqual(shell(root, false, process.getuid() + 1).status, 0);
  const normalUid = process.getuid;
  process.getuid = () => normalUid() + 1;
  try {
    assert.throws(() => resolveHostStorage(root), /another user/);
  } finally {
    process.getuid = normalUid;
  }
  const outside = fixture(t);
  symlinkSync(outside, join(root, "alias"));
  const missingChild = join(root, "alias", "missing");
  assert.throws(() => resolveHostStorage(missingChild), /canonical/);
  assert.notEqual(shell(missingChild).status, 0);
  const fileRoot = join(root, "not-directory");
  writeFileSync(fileRoot, "synthetic");
  assert.throws(() => resolveHostStorage(fileRoot), /unsupported type/);
  assert.notEqual(shell(fileRoot).status, 0);
  const stateRoot = fixture(t);
  writeFileSync(join(stateRoot, "state"), "synthetic");
  assert.throws(() => resolveHostStorage(stateRoot), /unsupported type/);
  assert.notEqual(shell(stateRoot).status, 0);
});


test("AT03 early Host and external profile lock paths reject redirected parents before creating files", (t) => {
  const root = fixture(t), outside = fixture(t);
  symlinkSync(outside, join(root, "state"));
  assert.throws(() => hostStorageLockPath(root), /canonical|unsupported/);
  assert.equal(existsSync(join(outside, "migrations")), false);
  assert.throws(() => acquireStorageLock(join(root, "state", "nested", "profile.lock")), /canonical/);
  assert.equal(existsSync(join(outside, "nested")), false);
});

test("AT03 verified dead and reused-PID lock records recover; unknown live identity remains protected", (t) => {
  const root = fixture(t), lock = join(root, "writer.lock");
  writeAtomicJsonFile(lock, {pid: process.pid, start:"different verified birth",id:"synthetic",process_start_encoding:"ps_lstart_C_v1"});
  acquireStorageLock(lock)();
  writeAtomicJsonFile(lock, {pid: process.pid, start:"unknown encoding",id:"synthetic"});
  assert.throws(() => acquireStorageLock(lock), /another writer/);
  rmSync(lock);
  const child = spawnSync(process.execPath, ["-e", ""], {encoding:"utf8"});
  assert.equal(child.status, 0);
  writeAtomicJsonFile(lock, {pid:child.pid, schema_version:"legacy",target:"bound"});
  acquireStorageLock(lock, {acceptLegacyOwner: record => record.schema_version === "legacy" && record.target === "bound"})();
  assert.equal(existsSync(lock), false);
});


for (const absolute of [false,true]) test(`AT02/AT03 F08 APNs ${absolute ? "absolute Host-owned" : "relative"} key moves privately, snapshots and reverses latest bytes`, async t=>{
 const root=fixture(t),snapshot=fixture(t);legacy(root);
 const key=join(root,'keys/synthetic-apns-key.pem'),original=absolute?key:'keys/synthetic-apns-key.pem';
 writeAtomicTextFile(key,'synthetic-key-before');
 writeAtomicJsonFile(join(root,'apns.local.json'),{enabled:true,environment:'sandbox',team_id:'fixture',key_id:'fixture',topic:'test.fixture',key_path:original});
 const {readApnsLocalConfig}=await import('./apns-config.mjs');
 assert.equal(readApnsLocalConfig(root).keyPath,key);
 const layout=migrate(root),active=join(root,'credentials/apns/synthetic-apns-key.pem');
 assert.equal(readApnsLocalConfig(root).keyPath,active);assert.equal(readApnsLocalConfig(root).enabled,true);
 assert.equal(statSync(active).mode&0o777,0o600);assert.equal(statSync(join(root,'credentials/apns')).mode&0o777,0o700);
 writeAtomicTextFile(active,'synthetic-key-latest');
 const {snapshotHostStorage}=await import('./storage-snapshot.mjs');snapshotHostStorage(root,snapshot);
 assert.equal(readApnsLocalConfig(snapshot).keyPath,join(snapshot,'credentials/apns/synthetic-apns-key.pem'));
 assert.equal(readFileSync(readApnsLocalConfig(snapshot).keyPath,'utf8'),'synthetic-key-latest');
 rollbackHostStorage(root,{assertQuiescent:quiet,binding});
 assert.equal(readApnsLocalConfig(root).keyPath,key);assert.equal(readFileSync(key,'utf8'),'synthetic-key-latest');
 assert.equal(JSON.parse(readFileSync(join(root,'apns.local.json'))).key_path,original);
});

test('AT01/AT12 F08 external APNs override and unrelated p8 remain under their existing owners', async t=>{
 const root=fixture(t),external=fixture(t);legacy(root);
 const key=join(external,'external.p8');writeAtomicTextFile(key,'synthetic-external');
 writeAtomicTextFile(join(root,'unreferenced.p8'),'synthetic-unrelated');
 writeAtomicJsonFile(join(root,'apns.local.json'),{key_path:key});
 const layout=migrate(root);assert.equal(layout.manifest.apns_key,undefined);
 assert.equal(JSON.parse(readFileSync(layout.path('apns.local.json'))).key_path,key);
 assert.equal(readFileSync(key,'utf8'),'synthetic-external');assert.equal(readFileSync(join(root,'unreferenced.p8'),'utf8'),'synthetic-unrelated');
 rollbackHostStorage(root,{assertQuiescent:quiet,binding});assert.equal(JSON.parse(readFileSync(join(root,'apns.local.json'))).key_path,key);
});

for(const phase of ['copy:keys/key.p8','before-commit','after-commit']) test(`AT04 F08 APNs key authority survives ${phase} fault and retry`, async t=>{
 const root=fixture(t);legacy(root);writeAtomicTextFile(join(root,'keys/key.p8'),'synthetic-key');writeAtomicJsonFile(join(root,'apns.local.json'),{key_path:'keys/key.p8'});
 assert.throws(()=>migrate(root,{checkpoint(current){if(current===phase)throw new Error('synthetic boundary');}}),/synthetic boundary/);
 const {readApnsLocalConfig}=await import('./apns-config.mjs');
 assert.equal(readApnsLocalConfig(root).keyPath,join(root,phase==='after-commit'?'credentials/apns/key.p8':'keys/key.p8'));
 migrate(root);assert.equal(readApnsLocalConfig(root).keyPath,join(root,'credentials/apns/key.p8'));
});


test('AT03 malformed private envelopes report metadata without JSON body fragments', t=>{
 const root=fixture(t);
 const script=`
 import assert from 'node:assert/strict';import {join} from 'node:path';import {spawnSync} from 'node:child_process';
 import {initializeHostStorage} from './host-service/storage-migration.mjs';import {writeAtomicJsonFile,writeAtomicTextFile} from './host-service/atomic-file.mjs';
 const root=process.env.OYSTERUN_CONFIG_DIR,marker='P299_PRIVATE_BODY_MUST_NOT_ESCAPE';initializeHostStorage(root,{binding:{port:18789}});writeAtomicJsonFile(join(root,'config/host.json'),{port:18789});
 const config=await import('./host-service/config.mjs');const voice=await import('./host-service/voice-input-service.mjs');const {ApnsDeviceStore}=await import('./host-service/apns-device-store.mjs');const {readLocalServiceControlToken}=await import('./host-service/service-control-token.mjs');
 for(const [relative,read] of [['credentials/dashboard.json',()=>config.readDashboardCredentials()],['credentials/cloud_identity.json',()=>config.readCloudIdentity()],['credentials/voice_input.local.json',()=>voice.readVoiceInputPrivateSettings(root)],['credentials/apns.devices.json',()=>new ApnsDeviceStore({configDir:root}).read()],['credentials/service-control-token.json',()=>readLocalServiceControlToken({configDir:root})]]){
  writeAtomicTextFile(join(root,relative),'{"private":"'+marker+'" invalid}');let failure;try{read()}catch(error){failure=error};assert.ok(failure);assert.ok(!failure.message.includes(marker));writeAtomicJsonFile(join(root,relative),{});
 }
 const {runProductCli}=await import('./host-service/cli/product-cli.mjs');let output='';const stream={write(value){output+=value}};
 const profile=join(root,'external-profile.json');writeAtomicTextFile(profile,'{"token":"'+marker+'" invalid}');
 const status=await runProductCli({argv:['auth','status','--json'],env:{...process.env,OYSTERUN_CLI_PROFILE_PATH:profile},stdout:stream,stderr:stream,fetchFn(){throw Error('Unexpected network')}});assert.notEqual(status,0);assert.ok(!output.includes(marker));
 writeAtomicTextFile(join(root,'credentials/dashboard.dev.json'),'{"password":"'+marker+'" invalid}');const result=spawnSync(process.execPath,['tool_scripts/stack_dashboard_credentials.mjs','status','--config-dir',root,'--json'],{encoding:'utf8',env:process.env});assert.notEqual(result.status,0);assert.ok(!(result.stdout+result.stderr).includes(marker));
 `;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('..',import.meta.url),env:{...process.env,OYSTERUN_CONFIG_DIR:root},encoding:'utf8'});assert.equal(result.status,0,result.stdout+result.stderr);
});


test('AT02/AT04 F08 rotated APNs key remains the latest explicit reference after reverse commit', async t=>{
 const root=fixture(t);legacy(root);writeAtomicTextFile(join(root,'first.p8'),'synthetic-first');writeAtomicJsonFile(join(root,'apns.local.json'),{key_path:'first.p8'});
 const layout=migrate(root);writeAtomicTextFile(join(root,'credentials/apns/rotated.p8'),'synthetic-rotated');writeAtomicJsonFile(layout.path('apns.local.json'),{key_path:'credentials/apns/rotated.p8'});
 rollbackHostStorage(root,{assertQuiescent:quiet,binding});
 const {readApnsLocalConfig}=await import('./apns-config.mjs');assert.equal(readApnsLocalConfig(root).keyPath,join(root,'credentials/apns/rotated.p8'));assert.equal(readFileSync(readApnsLocalConfig(root).keyPath,'utf8'),'synthetic-rotated');
});

test('AT03 F08 APNs key alias refuses migration without changing the external file', t=>{
 const root=fixture(t),outside=fixture(t);legacy(root);writeAtomicTextFile(join(outside,'key.p8'),'synthetic-outside');symlinkSync(join(outside,'key.p8'),join(root,'key.p8'));writeAtomicJsonFile(join(root,'apns.local.json'),{key_path:'key.p8'});
 assert.throws(()=>migrate(root),/unsupported|canonical/);assert.equal(readFileSync(join(outside,'key.p8'),'utf8'),'synthetic-outside');assert.equal(existsSync(join(root,STORAGE_MANIFEST)),false);
});


test('AT03 v2 config reads avoid credential-order rewrites and defer optional backfill under another writer', t=>{
 const root=fixture(t);
 const script=`
 import assert from 'node:assert/strict';import {join} from 'node:path';import {readFileSync,statSync} from 'node:fs';import {spawnSync} from 'node:child_process';
 import {initializeHostStorage} from './host-service/storage-migration.mjs';import {writeAtomicJsonFile} from './host-service/atomic-file.mjs';import {withStorageLock,hostStorageLockPath} from './host-service/storage-lock.mjs';
 const root=process.env.OYSTERUN_CONFIG_DIR;initializeHostStorage(root,{binding:{port:18789}});writeAtomicJsonFile(join(root,'config/host.json'),{port:18789});
 const {writeConfig,readConfig}=await import('./host-service/config.mjs');const {hashDashboardPassword}=await import('./host-service/dashboard-password.mjs');
 writeConfig({dashboard_user:'fixture',dashboard_password_hash:hashDashboardPassword('synthetic-password'),display_name:'before'});readConfig();
 const paths=[join(root,'config/host.json'),join(root,'credentials/dashboard.json')],before=paths.map(path=>({inode:statSync(path).ino,body:readFileSync(path,'utf8')}));
 for(let n=0;n<5;n++)readConfig();assert.deepEqual(paths.map(path=>({inode:statSync(path).ino,body:readFileSync(path,'utf8')})),before);
 const check=()=>{const child=spawnSync(process.execPath,['--input-type=module','-e',"import {readConfig} from './host-service/config.mjs';if(readConfig().port!==18789)throw Error('Wrong fixture port')"],{env:process.env,encoding:'utf8',timeout:5000});assert.equal(child.status,0,child.stderr);};
 withStorageLock(hostStorageLockPath(root),check);
 writeAtomicJsonFile(paths[0],{port:18789,display_name:'latest-external-write'});const inode=statSync(paths[0]).ino;
 withStorageLock(hostStorageLockPath(root),check);assert.equal(statSync(paths[0]).ino,inode);
 assert.equal(readConfig().display_name,'latest-external-write');assert.notEqual(statSync(paths[0]).ino,inode);
 `;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('..',import.meta.url),env:{...process.env,OYSTERUN_CONFIG_DIR:root},encoding:'utf8'});assert.equal(result.status,0,result.stderr+result.stdout);
});


for(const phase of ['prepare','copy:cli-profiles.json','before-commit']) test(`AT03/AT04 standalone CLI profile migration resumes ${phase} from its exact journal`, async t=>{
 const home=fixture(t),root=join(home,'.oysterun');mkdirSync(root);writeAtomicJsonFile(join(root,'cli-profiles.json'),{profiles:{fixture:{token:'synthetic-before'}}});
 const binding={scope:'global_cli_profiles',root};assert.throws(()=>migrateHostStorage(root,{binding,assertQuiescent:quiet,checkpoint(current){if(current===phase)throw Error('synthetic boundary')}}),/synthetic boundary/);
 writeAtomicJsonFile(join(root,'cli-profiles.json'),{profiles:{fixture:{token:'synthetic-latest'}}});
 const {prepareGlobalCliProfileStorage}=await import('./cli-profile-storage.mjs');prepareGlobalCliProfileStorage({},home);
 assert.equal(resolveHostStorage(root).version,2);assert.equal(JSON.parse(readFileSync(join(root,'credentials/cli-profiles.json'))).profiles.fixture.token,'synthetic-latest');
});

test('AT12 standalone CLI recovery leaves a newly acquired Host owner unchanged',async t=>{
 const home=fixture(t),root=join(home,'.oysterun');mkdirSync(root);writeAtomicJsonFile(join(root,'cli-profiles.json'),{profiles:{}});const binding={scope:'global_cli_profiles',root};
 assert.throws(()=>migrateHostStorage(root,{binding,assertQuiescent:quiet,checkpoint(phase){if(phase==='copy:cli-profiles.json')throw Error('synthetic boundary')}}),/synthetic boundary/);
 writeAtomicJsonFile(join(root,'config/host.json'),{port:18777});const before=readFileSync(join(root,'config/host.json'));
 const {prepareGlobalCliProfileStorage}=await import('./cli-profile-storage.mjs');prepareGlobalCliProfileStorage({},home);assert.equal(resolveHostStorage(root).version,1);assert.deepEqual(readFileSync(join(root,'config/host.json')),before);
});


test('AT01/AT07 a v2 PID marker cannot turn missing Host config into default port8802', t=>{
 const root=fixture(t);initializeHostStorage(root,{binding:{scope:'isolated_pid_marker',port:18789}});writeAtomicTextFile(join(root,'runtime/pids/oysterun-host.pid'),'999999');
 const script=`import assert from 'node:assert/strict';import {readConfig} from './host-service/config.mjs';assert.throws(()=>readConfig(),/Existing Host service has no config/);`;
 const env={...process.env,OYSTERUN_CONFIG_DIR:root};delete env.OYSTERUN_PORT;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('..',import.meta.url),env,encoding:'utf8'});assert.equal(result.status,0,result.stderr+result.stdout);assert.equal(existsSync(join(root,'config/host.json')),false);assert.equal(existsSync(join(root,'config.json')),false);
});


test('AT01/AT03 split dashboard authentication refuses a redirected credential file', t=>{
 const root=fixture(t),outside=fixture(t);initializeHostStorage(root,{binding:{port:18789}});writeAtomicJsonFile(join(outside,'outside.json'),{dashboard_user:'synthetic'});symlinkSync(join(outside,'outside.json'),join(root,'credentials/dashboard.json'));
 const script=`import assert from 'node:assert/strict';import {readDashboardCredentials} from './host-service/config.mjs';assert.throws(()=>readDashboardCredentials(),/unsupported/);`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('..',import.meta.url),env:{...process.env,OYSTERUN_CONFIG_DIR:root},encoding:'utf8'});assert.equal(result.status,0,result.stderr+result.stdout);assert.deepEqual(JSON.parse(readFileSync(join(outside,'outside.json'))),{dashboard_user:'synthetic'});
});


test('AT01/AT07 a bound v2 Host manifest is retained installation evidence when config/runtime are missing', t=>{
 const root=fixture(t);initializeHostStorage(root,{binding:{scope:'isolated_bound_host',port:18789}});const path=join(root,STORAGE_MANIFEST);const manifest=JSON.parse(readFileSync(path));writeAtomicJsonFile(path,{...manifest,host_binding:{root,stack:'production',port:18789,service_label:'com.oysterun.host'}});const before=readFileSync(path);
 const script=`import assert from 'node:assert/strict';import {readConfig} from './host-service/config.mjs';assert.throws(()=>readConfig(),/Existing Host service has no config/);`;
 const env={...process.env,OYSTERUN_CONFIG_DIR:root};delete env.OYSTERUN_PORT;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('..',import.meta.url),env,encoding:'utf8'});assert.equal(result.status,0,result.stderr+result.stdout);assert.equal(existsSync(join(root,'config/host.json')),false);assert.deepEqual(readFileSync(path),before);
});
