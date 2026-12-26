// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  assertServiceMigrationInvariants,
  commitServiceDefinitionMigration,
  inspectServiceDefinition,
  renderServiceDefinition,
  restoreServiceDefinitionSnapshot,
  snapshotServiceDefinition,
  structuralServiceDefinitionDiff,
} from "./service-definition-migration.mjs";

const runtime = Object.freeze({
  node_path: "/opt/task/node/bin/node",
  node_realpath: "/opt/task/node/bin/node-real",
  node_version: "v22.19.0",
  node_abi: "127",
  npm_cli_path: "/opt/task/node/lib/node_modules/npm/bin/npm-cli.js",
  npm_cli_realpath: "/opt/task/node/lib/node_modules/npm/bin/npm-cli-real.js",
  npm_version: "10.9.3",
  platform: "darwin",
  architecture: "arm64",
  toolchain_identity_digest: "a".repeat(64),
});

function bundle(overrides = {}) {
  return {
    schema_version: 1,
    artifact: {
      package_root: "/opt/task/prefix/lib/node_modules/oysterun",
      package_realpath: "/opt/task/prefix/lib/node_modules/oysterun",
      package_version: "2.0.0",
      integrity_sha256: "b".repeat(64),
    },
    host: {
      launch_domain: "gui/501",
      user: "fixture-user",
      stack_name: "test_p226",
      port: 49226,
      config_dir: "/opt/task/config",
      stack_root: "/opt/task/stacks/test_p226",
      log_dir: "/opt/task/stacks/test_p226/logs",
      host_log: "/opt/task/stacks/test_p226/logs/oysterun-host-test_p226.log",
      service_label: "com.oysterun.host.test-p226",
      stack_kind: "custom",
      production: false,
    },
    runtime,
    update: {
      registry_authority: "task_registry",
      registry_url: "http://127.0.0.1:49227",
      state_path: "/opt/task/config/update-registry.json",
    },
    provider_resolution: {
      path_entries: ["/opt/task/node/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"],
      environment: { PROVIDER_MODE: "future" },
    },
    version_owned: {
      environment: { OLD_REMOVED: null, NEW_ADDED: "yes", CHANGED: "new" },
      top_level: { ProcessType: "Interactive", EnableTransactions: true },
      run_at_load: true,
      keep_alive: true,
      throttle_interval: 12,
    },
    ...overrides,
  };
}

test("P233 successive releases may commit and restore identical source/target definitions without weakening drift guards", (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p233-identical-definition-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const definitionPath = join(root, "owned.plist");
  const rendered = renderServiceDefinition(bundle());
  writeFileSync(definitionPath, rendered.bytes, { mode: 0o640 });
  // Ensure the fixture starts at 0o640 regardless of process umask (e.g. umask 077).
  chmodSync(definitionPath, 0o640);
  assert.equal(lstatSync(definitionPath).mode & 0o777, 0o640);
  const snapshot = snapshotServiceDefinition({ definitionPath, snapshotPath: join(root, "snapshot.json") });
  assert.equal(snapshot.sha256, rendered.sha256);
  assert.equal(commitServiceDefinitionMigration({ definitionPath, snapshot, rendered }).state, "target");
  assert.equal(readFileSync(definitionPath, "utf8"), rendered.bytes);
  assert.equal(lstatSync(definitionPath).mode & 0o777, 0o640);
  restoreServiceDefinitionSnapshot({ definitionPath, snapshot, rendered });
  assert.equal(readFileSync(definitionPath, "utf8"), rendered.bytes);
  assert.equal(lstatSync(definitionPath).mode & 0o777, 0o640);
  writeFileSync(definitionPath, rendered.bytes + "\n");
  assert.throws(() => commitServiceDefinitionMigration({ definitionPath, snapshot, rendered }), /changed after snapshot/);
});

test("P226 renderer is deterministic, side-effect-free, and accepts generic target-owned evolution", () => {
  const input = bundle();
  const before = JSON.stringify(input);
  const first = renderServiceDefinition(input);
  process.env.P226_AMBIENT_INJECTION = "must-not-merge";
  const second = renderServiceDefinition(input);
  delete process.env.P226_AMBIENT_INJECTION;
  assert.equal(first.bytes, second.bytes);
  assert.equal(JSON.stringify(input), before);
  assert.equal(first.definition.EnvironmentVariables.NEW_ADDED, "yes");
  assert.equal(Object.hasOwn(first.definition.EnvironmentVariables, "OLD_REMOVED"), false);
  assert.equal(first.definition.EnvironmentVariables.PROVIDER_MODE, "future");
  assert.equal(first.definition.ProcessType, "Interactive");
  assert.equal(first.definition.EnableTransactions, true);
  assert.doesNotMatch(first.bytes, /P226_AMBIENT_INJECTION/);
});

test("P226 renderer CLI writes deterministic output with the bounded metadata contract", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p226-render-cli-"));
  try {
    const input = join(root, "bundle.json");
    const output = join(root, "service.plist");
    writeFileSync(input, JSON.stringify(bundle()));
    const result = spawnSync(process.execPath, [
      "host-service/service-definition-migration.mjs", "render",
      "--input", input, "--output", output,
    ], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(output, "utf8"), renderServiceDefinition(bundle()).bytes);
    assert.equal(lstatSync(output).mode & 0o777, 0o600);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P565 the rendered LaunchAgent carries the persisted Node and npm identity, and a release cannot replace it", () => {
  // Behaviour proof for the mapping P193's boundary case reads as source (Verifier 1, P565 part 2).
  const rendered = renderServiceDefinition(bundle());
  assert.equal(rendered.definition.EnvironmentVariables.OYSTERUN_NODE_BIN, runtime.node_path);
  assert.equal(rendered.definition.EnvironmentVariables.OYSTERUN_NPM_CLI, runtime.npm_cli_path);
  assert.throws(
    () => renderServiceDefinition(bundle({
      version_owned: {
        environment: { OYSTERUN_NPM_CLI: "/tmp/replacement-npm-cli.js" },
        top_level: {}, run_at_load: true, keep_alive: true, throttle_interval: 10,
      },
    })),
    /protected invariant: OYSTERUN_NPM_CLI/
  );
});

test("P226 renderer rejects collisions with protected environment and top-level invariants", () => {
  assert.throws(
    () => renderServiceDefinition(bundle({
      version_owned: {
        environment: { OYSTERUN_NODE_BIN: "/tmp/replacement" },
        top_level: {}, run_at_load: true, keep_alive: true, throttle_interval: 10,
      },
    })),
    /protected invariant: OYSTERUN_NODE_BIN/
  );
  assert.throws(
    () => renderServiceDefinition(bundle({
      version_owned: {
        environment: {}, top_level: { ProgramArguments: ["/tmp/replacement"] },
        run_at_load: true, keep_alive: true, throttle_interval: 10,
      },
    })),
    /protected invariant: ProgramArguments/
  );
});

test("P226 structural diff diagnoses generic add/remove/change and future PATH evolution", () => {
  const source = renderServiceDefinition(bundle({
    version_owned: { environment: { OLD_REMOVED: "yes", CHANGED: "old" }, top_level: {}, run_at_load: true, keep_alive: true, throttle_interval: 10 },
  })).definition;
  // P659: provider_resolution no longer feeds the PATH; an older release's
  // definition with frozen provider folders is the PATH evolution case.
  source.EnvironmentVariables.PATH = "/old/provider/bin:/usr/bin:/bin:/usr/sbin:/sbin";
  const target = renderServiceDefinition(bundle()).definition;
  const diff = structuralServiceDefinitionDiff(source, target);
  assert.ok(diff.added.some((entry) => entry.path === "EnvironmentVariables.NEW_ADDED"));
  assert.ok(diff.removed.some((entry) => entry.path === "EnvironmentVariables.OLD_REMOVED"));
  assert.ok(diff.changed.some((entry) => entry.path === "EnvironmentVariables.CHANGED"));
  assert.ok(diff.changed.some((entry) => entry.path === "EnvironmentVariables.PATH"));
  assert.ok(diff.added.some((entry) => entry.path === "ProcessType"));
});

test("P226 unchanged definitions are an exact no-diff control", () => {
  const definition = renderServiceDefinition(bundle()).definition;
  assert.deepEqual(structuralServiceDefinitionDiff(definition, definition), {
    added: [], removed: [], changed: [],
  });
});

test("P226 invariant comparison rejects every Node/npm identity drift and protected Host drift", () => {
  const source = bundle();
  assert.doesNotThrow(() => assertServiceMigrationInvariants(source, bundle()));
  for (const field of [
    "node_path", "node_realpath", "node_version", "node_abi", "npm_cli_path",
    "npm_cli_realpath", "npm_version", "platform", "architecture",
    "toolchain_identity_digest",
  ]) {
    assert.throws(
      () => assertServiceMigrationInvariants(source, bundle({ runtime: { ...runtime, [field]: `${runtime[field]}-changed` } })),
      new RegExp(field)
    );
  }
  for (const field of ["launch_domain", "user", "stack_name", "port", "config_dir", "stack_root", "log_dir", "host_log", "service_label", "stack_kind", "production"]) {
    const changedValue = field === "port" ? 49999 : `${source.host[field]}-changed`;
    const changedHost = { ...source.host, [field]: changedValue };
    if (field === "log_dir") {
      changedHost.host_log = `${changedValue}/oysterun-host-test_p226.log`;
    }
    const changedUpdate = field === "config_dir"
      ? { ...source.update, state_path: `${changedValue}/update-registry.json` }
      : source.update;
    assert.throws(
      () => assertServiceMigrationInvariants(source, bundle({ host: changedHost, update: changedUpdate })),
      new RegExp(field)
    );
  }
  for (const field of ["registry_authority", "registry_url", "state_path"]) {
    assert.throws(
      () => assertServiceMigrationInvariants(source, bundle({ update: { ...source.update, [field]: `${source.update[field]}-changed` } })),
      new RegExp(field)
    );
  }
});

test("P226 commit rechecks source bytes, requires full renderer equality, commits atomically, and rolls back", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p226-definition-"));
  try {
    const definitionPath = join(root, "service.plist");
    const snapshotPath = join(root, "snapshot.json");
    const sourceRender = renderServiceDefinition(bundle({ version_owned: { environment: { CHANGED: "old" }, top_level: {}, run_at_load: true, keep_alive: true, throttle_interval: 10 } }));
    const targetRender = renderServiceDefinition(bundle());
    writeFileSync(definitionPath, sourceRender.bytes);
    chmodSync(definitionPath, 0o640);
    const sourceMetadata = lstatSync(definitionPath);
    const snapshot = snapshotServiceDefinition({ definitionPath, snapshotPath });

    const injected = targetRender.bytes.replace("</dict>\n</plist>", "  <key>InjectedUnknown</key>\n  <true/>\n</dict>\n</plist>");
    assert.throws(() => commitServiceDefinitionMigration({ definitionPath, snapshot, rendered: targetRender, candidateBytes: injected }), /target renderer/);
    assert.equal(readFileSync(definitionPath, "utf8"), sourceRender.bytes);
    // P659: the rendered PATH is the Node folder plus the fixed system folders.
    const renderedPath = "/opt/task/node/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
    assert.ok(targetRender.bytes.includes(`<string>${renderedPath}</string>`));
    const injectedPath = targetRender.bytes.replace(
      `<string>${renderedPath}</string>`,
      `<string>/unbound/path:${renderedPath}</string>`
    );
    assert.throws(
      () => commitServiceDefinitionMigration({ definitionPath, snapshot, rendered: targetRender, candidateBytes: injectedPath }),
      /target renderer/
    );

    writeFileSync(definitionPath, `${sourceRender.bytes}\n<!-- concurrent change -->\n`);
    assert.throws(() => commitServiceDefinitionMigration({ definitionPath, snapshot, rendered: targetRender }), /changed after snapshot/);

    writeFileSync(definitionPath, sourceRender.bytes);
    const committed = commitServiceDefinitionMigration({ definitionPath, snapshot, rendered: targetRender });
    assert.equal(committed.state, "target");
    assert.equal(readFileSync(definitionPath, "utf8"), targetRender.bytes);
    const committedMetadata = lstatSync(definitionPath);
    assert.equal(committedMetadata.mode & 0o777, sourceMetadata.mode & 0o777);
    assert.equal(committedMetadata.uid, sourceMetadata.uid);
    assert.equal(committedMetadata.gid, sourceMetadata.gid);
    assert.equal(inspectServiceDefinition({ definitionPath, snapshot, rendered: targetRender }).state, "target");

    const restored = restoreServiceDefinitionSnapshot({ definitionPath, snapshot, rendered: targetRender });
    assert.equal(restored.state, "source");
    assert.equal(readFileSync(definitionPath, "utf8"), sourceRender.bytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P226 snapshots reject service-definition symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p226-definition-symlink-"));
  try {
    const target = join(root, "target.plist");
    const link = join(root, "service.plist");
    writeFileSync(target, renderServiceDefinition(bundle()).bytes);
    symlinkSync(target, link);
    assert.throws(
      () => snapshotServiceDefinition({ definitionPath: link, snapshotPath: join(root, "snapshot.json") }),
      /non-symlink/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P226 absent definitions remain absent through snapshot and rollback", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p226-no-definition-"));
  try {
    const definitionPath = join(root, "service.plist");
    const snapshot = snapshotServiceDefinition({ definitionPath, snapshotPath: join(root, "snapshot.json") });
    assert.equal(snapshot.existed, false);
    commitServiceDefinitionMigration({ definitionPath, snapshot, rendered: renderServiceDefinition(bundle()) });
    assert.equal(inspectServiceDefinition({ definitionPath, snapshot, rendered: renderServiceDefinition(bundle()) }).state, "target");
    restoreServiceDefinitionSnapshot({ definitionPath, snapshot, rendered: renderServiceDefinition(bundle()) });
    assert.equal(inspectServiceDefinition({ definitionPath, snapshot, rendered: renderServiceDefinition(bundle()) }).state, "absent");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
