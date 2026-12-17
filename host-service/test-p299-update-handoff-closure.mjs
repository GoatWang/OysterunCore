// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { checkHandoffClosure, UPDATE_HANDOFF_ENTRIES } from "../tool_scripts/check_update_handoff_closure.mjs";
import { HOST_STORAGE_FAMILIES } from "./storage-layout.mjs";
import { compatibilityPointer, compatibilityRender } from "./lifecycle-compatibility.mjs";
import { RUNTIME_IDENTITY_STORAGE_PATH, renderServiceDefinition } from "./service-definition-migration.mjs";

const HOST_SERVICE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(HOST_SERVICE);

function bundle(configDir = "/opt/task/config") {
  return {
    schema_version: 1,
    artifact: { package_root: "/opt/task/prefix/lib/node_modules/oysterun", package_realpath: "/opt/task/prefix/lib/node_modules/oysterun", package_version: "2.0.0", integrity_sha256: "b".repeat(64) },
    host: { launch_domain: "gui/501", user: "fixture-user", stack_name: "test_p299", port: 49299, config_dir: configDir, stack_root: "/opt/task/stacks/test_p299", log_dir: "/opt/task/stacks/test_p299/logs", host_log: "/opt/task/stacks/test_p299/logs/oysterun-host-test_p299.log", service_label: "com.oysterun.host.test-p299", stack_kind: "custom", production: false },
    runtime: { node_path: "/opt/task/node/bin/node", node_realpath: "/opt/task/node/bin/node-real", node_version: "v22.19.0", node_abi: "127", npm_cli_path: "/opt/task/node/lib/node_modules/npm/bin/npm-cli.js", npm_cli_realpath: "/opt/task/node/lib/node_modules/npm/bin/npm-cli-real.js", npm_version: "10.9.3", platform: "darwin", architecture: "arm64", toolchain_identity_digest: "a".repeat(64) },
    update: { registry_authority: "task_registry", registry_url: "http://127.0.0.1:49300", state_path: `${configDir}/update-registry.json` },
    provider_resolution: { path_entries: ["/opt/task/node/bin", "/usr/bin", "/bin"], environment: {} },
    version_owned: { environment: {}, top_level: {}, run_at_load: true, keep_alive: true, throttle_interval: 12 },
  };
}

test("P299 update handoff entries import node: built-ins only (no module an old updater may hold)", () => {
  const report = checkHandoffClosure(REPO_ROOT);
  assert.deepEqual(report.entries.map((e) => e.entry), [...UPDATE_HANDOFF_ENTRIES]);
  for (const entry of report.entries) {
    assert.deepEqual(entry.relative_edges, [], `${entry.entry} has relative imports: ${JSON.stringify(entry.relative_edges)}`);
    assert.deepEqual(entry.modules, [entry.entry]);
  }
  assert.equal(report.ok, true);
});

test("P299 the checker reports a relative import and a missing old export as a hazard", () => {
  const root = mkdtempSync(join(tmpdir(), "p299-handoff-checker-"));
  try {
    const write = (base, rel, text) => { mkdirSync(dirname(join(base, rel)), { recursive: true }); writeFileSync(join(base, rel), text); };
    write(join(root, "new"), "host-service/service-definition-migration.mjs", 'import { syncStorageDirectory } from "./atomic-file.mjs";\nexport const x = 1;\n');
    write(join(root, "new"), "host-service/atomic-file.mjs", "export function syncStorageDirectory() {}\n");
    write(join(root, "old"), "host-service/atomic-file.mjs", "export function writeAtomicJsonFile() {}\n");
    const report = checkHandoffClosure(join(root, "new"), [join(root, "old")]);
    assert.equal(report.ok, false);
    assert.deepEqual(report.entries[0].old_package_hazards.map((h) => h.missing_exports), [["syncStorageDirectory"]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P299 inlined handoff constants stay equal to their single sources", () => {
  assert.equal(RUNTIME_IDENTITY_STORAGE_PATH, HOST_STORAGE_FAMILIES["node-npm-runtime-identity.json"]);
  assert.equal(compatibilityPointer("/opt/task/config"), "/opt/task/config/lifecycle-compatibility.json");
});

test("P299 the entry loads and renders inside a process that already holds OLD sibling modules", async () => {
  // Reproduce the published-updater situation: the package directory first holds old modules that the
  // running process imports (cached by URL), then the new package replaces the files and the updater
  // imports only the entry with an operation query.
  const root = mkdtempSync(join(tmpdir(), "p299-handoff-mixed-"));
  try {
    const pkg = join(root, "package", "host-service");
    mkdirSync(pkg, { recursive: true });
    const oldModules = {
      "atomic-file.mjs": "export function writeAtomicJsonFile() { return 'old'; }\n",
      "storage-layout.mjs": "export const OLD_ONLY = true;\n",
      "lifecycle-compatibility.mjs": "export function readCompatibility() { return 'old'; }\n",
    };
    for (const [name, text] of Object.entries(oldModules)) {
      writeFileSync(join(pkg, name), text);
      await import(pathToFileURL(join(pkg, name)).href); // now cached at the plain URL, as in the old process
    }
    copyFileSync(join(HOST_SERVICE, "service-definition-migration.mjs"), join(pkg, "service-definition-migration.mjs"));
    const entry = await import(`${pathToFileURL(join(pkg, "service-definition-migration.mjs")).href}?operation=p299-test`);
    const rendered = entry.renderServiceDefinition(bundle(join(root, "config")));
    assert.match(rendered.bytes, /<plist version="1.0">/);
    assert.equal(rendered.sha256, renderServiceDefinition(bundle(join(root, "config"))).sha256);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P299 with a compatibility pointer the fresh-process delegation behaves exactly like compatibilityRender", () => {
  const root = mkdtempSync(join(tmpdir(), "p299-handoff-compat-"));
  try {
    const configDir = join(root, "config");
    mkdirSync(configDir, { recursive: true });
    const base = renderServiceDefinition(bundle(configDir), { compatibility: false });
    // No pointer: base render, no child process.
    assert.deepEqual(renderServiceDefinition(bundle(configDir)), base);
    // A pointer naming a missing descriptor: both paths fail the same way.
    writeFileSync(compatibilityPointer(configDir), JSON.stringify({ descriptor_path: join(configDir, "lifecycle-compat", "missing", "descriptor.json"), sha256: "0".repeat(64) }));
    let inProcess;
    try { compatibilityRender(base, bundle(configDir)); } catch (error) { inProcess = error.message; }
    assert.ok(inProcess, "fixture must make compatibilityRender fail");
    assert.throws(() => renderServiceDefinition(bundle(configDir)), (error) => error.message === inProcess);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P299 a rollback copy keeps symlink modes so it matches the receipt digest made under another umask", async () => {
  const { copyRetainedPackage, digestContinuityPackage } = await import("./lifecycle-continuity-assets.mjs");
  const { lchmodSync, symlinkSync } = await import("node:fs").then((fs) => ({ lchmodSync: fs.lchmodSync, symlinkSync: fs.symlinkSync }));
  const root = mkdtempSync(join(tmpdir(), "p299-restore-copy-"));
  try {
    const source = join(root, "previous-oysterun");
    mkdirSync(join(source, "node_modules", ".bin"), { recursive: true });
    mkdirSync(join(source, "node_modules", "tool", "bin"), { recursive: true });
    writeFileSync(join(source, "node_modules", "tool", "bin", "cli.js"), "#!/usr/bin/env node\n", { mode: 0o755 });
    symlinkSync("../tool/bin/cli.js", join(source, "node_modules", ".bin", "tool"));
    // An install made under umask 077 on macOS leaves 0700 links; the Host copies under 022.
    if (typeof lchmodSync === "function") lchmodSync(join(source, "node_modules", ".bin", "tool"), 0o700);
    const receiptDigest = digestContinuityPackage(source);
    copyRetainedPackage(source, join(root, "restore-oysterun"));
    assert.equal(digestContinuityPackage(join(root, "restore-oysterun")), receiptDigest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function runWaitForHttp(scenario) {
  // Real wait_for_http from oysterun_service_common.sh; only curl, sleep and the launchctl readers are stubbed.
  const script = `
set -uo pipefail
source "${join(REPO_ROOT, "tool_scripts/oysterun_service_common.sh")}" >/dev/null 2>&1
is_macos() { return 0; }
STATE="$1"; RUNS=1; TICKS=0
sleep() { TICKS=$((TICKS + 1)); [ "$STATE" = crash ] && RUNS=$((RUNS + 1)); [ "$TICKS" -gt 50 ] && { echo "unbounded wait" >&2; exit 9; }; return 0; }
curl() { [ "$STATE" = slow ] && [ "$TICKS" -ge 20 ]; }
launchctl_runs_for_label() { echo "$RUNS"; }
launchctl_pid_for_label() { [ "$STATE" = slow ] && echo "$$"; return 0; }
launchctl_label_exists() { return 0; }
wait_for_http "http://127.0.0.1:1/health" "Host service" "" "/nonexistent.log" "com.oysterun.host.p299-test"
echo "healthy after $TICKS ticks"`;
  return spawnSync("/bin/bash", ["-c", script, "p299-wait", scenario], { encoding: "utf8" });
}

test("P299 the launchd start wait fails a Host that keeps exiting before health, and still waits for a slow live Host", () => {
  const crash = runWaitForHttp("crash");
  assert.equal(crash.status, 1, crash.stderr);
  assert.match(crash.stderr, /exited repeatedly before becoming healthy \(launchd relaunched it 3 times\)/);
  const slow = runWaitForHttp("slow");
  assert.equal(slow.status, 0, slow.stderr);
  assert.match(slow.stdout, /healthy after 20 ticks/);
});
