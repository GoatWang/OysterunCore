// P494-B (Owner 2026-11-09 "B"): the first update of a Linux Host set up before
// P494 creates the start-at-boot item like Setup; later updates only refresh it;
// an item the user removed or disabled is never recreated. An update ends with
// a production start, which is where this runs. Offline only: temporary HOME,
// fake systemd/linger directories and a recording command stub.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bootAutostartMessage,
  bootAutostartPaths,
  bootAutostartRecordPath,
  bootAutostartStatus,
  bootAutostartUpdateNotice,
  ensureBootAutostartOnStart,
  removeBootAutostart,
} from "./linux-boot-autostart.mjs";
import { buildLifecycleResult } from "./lifecycle-result.mjs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

// A Host set up before P494: config folder, no unit, no record.
function preP494Host(t, { lingerAllowed = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "p494b-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const homeDir = join(root, "home");
  const configDir = join(homeDir, ".oysterun");
  const systemdRunDir = join(root, "run-systemd-system");
  const lingerDir = join(root, "linger");
  for (const dir of [homeDir, configDir, systemdRunDir, lingerDir]) mkdirSync(dir, { recursive: true });
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args].join(" "));
    if (command === "loginctl" && lingerAllowed) writeFileSync(join(lingerDir, "u"), "");
    return { status: lingerAllowed ? 0 : 1 };
  };
  const install = (nodeBin = "/opt/node-v22/bin/node") => ({
    homeDir, configDir, nodeBin, packageRoot: "/home/u/.local/npm/lib/node_modules/oysterun",
  });
  const env = { run, userName: "u", systemdRunDir, lingerDir };
  const status = () => bootAutostartStatus({ platform: "linux", homeDir, userName: "u", systemdRunDir, lingerDir });
  const record = () => existsSync(bootAutostartRecordPath(configDir))
    ? JSON.parse(readFileSync(bootAutostartRecordPath(configDir), "utf8")) : null;
  return { calls, install, env, status, record, configDir, paths: bootAutostartPaths({ homeDir }) };
}

test("first update creates the item exactly like Setup and records it", (t) => {
  const h = preP494Host(t);
  assert.equal(h.status(), "not_installed");
  assert.equal(h.record(), null);
  assert.deepEqual(ensureBootAutostartOnStart(h.install(), h.env), { action: "created", state: "enabled" });
  assert.deepEqual(h.calls, ["systemctl --user daemon-reload", "loginctl --no-ask-password enable-linger"]);
  assert.equal(h.status(), "enabled");
  assert.equal(h.record().created_by, "first_start_after_update");
  assert.equal(h.record().schema, "oysterun.linux_boot_autostart_record.v1");
});

test("second update only refreshes the item (no linger request, no second creation)", (t) => {
  const h = preP494Host(t);
  ensureBootAutostartOnStart(h.install(), h.env);
  const firstRecord = h.record();
  h.calls.length = 0;
  assert.deepEqual(ensureBootAutostartOnStart(h.install(), h.env), { action: "unchanged", state: "enabled" });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(ensureBootAutostartOnStart(h.install("/opt/node-v24/bin/node"), h.env), { action: "refreshed", state: "enabled" });
  assert.match(readFileSync(h.paths.unitPath, "utf8"), /OYSTERUN_NODE_BIN=\/opt\/node-v24\/bin\/node/);
  assert.deepEqual(h.calls, ["systemctl --user daemon-reload"]);
  assert.deepEqual(h.record(), firstRecord, "the record is written once");
});

test("an item the user removed is not recreated by later updates", (t) => {
  const h = preP494Host(t);
  ensureBootAutostartOnStart(h.install(), h.env);
  removeBootAutostart({ homeDir: h.install().homeDir }, h.env); // oysterun uninstall / service:uninstall
  h.calls.length = 0;
  assert.deepEqual(ensureBootAutostartOnStart(h.install(), h.env), { action: "kept_removed", state: "not_installed" });
  assert.equal(existsSync(h.paths.unitPath), false);
  assert.deepEqual(h.calls, []);
  // Deleting the unit file by hand is the same.
  const g = preP494Host(t);
  ensureBootAutostartOnStart(g.install(), g.env);
  rmSync(g.paths.unitPath);
  rmSync(g.paths.wantsPath);
  assert.equal(ensureBootAutostartOnStart(g.install(), g.env).action, "kept_removed");
  assert.equal(existsSync(g.paths.unitPath), false);
});

test("an item the user disabled stays disabled; turned-off linger is not turned on again", (t) => {
  const h = preP494Host(t);
  ensureBootAutostartOnStart(h.install(), h.env);
  rmSync(h.paths.wantsPath); // systemctl --user disable oysterun-host.service
  rmSync(join(h.env.lingerDir, "u")); // loginctl disable-linger
  h.calls.length = 0;
  const result = ensureBootAutostartOnStart(h.install("/opt/node-v24/bin/node"), h.env);
  assert.equal(result.action, "refreshed");
  assert.equal(existsSync(h.paths.wantsPath), false, "the enable link is not restored");
  assert.equal(h.calls.includes("loginctl --no-ask-password enable-linger"), false);
  assert.equal(h.status(), "not_installed");
});

test("Hosts that already had the item (P494 Setup or reinstall) are recorded and only refreshed", (t) => {
  const h = preP494Host(t);
  ensureBootAutostartOnStart(h.install(), h.env);
  rmSync(bootAutostartRecordPath(h.configDir)); // installed before P494-B wrote a record
  h.calls.length = 0;
  assert.equal(ensureBootAutostartOnStart(h.install(), h.env).action, "unchanged");
  assert.equal(h.record().created_by, "existing_item");
  assert.deepEqual(h.calls, []);
});

test("linger refused: the update still creates the item and shows the exact command", (t) => {
  const h = preP494Host(t, { lingerAllowed: false });
  assert.deepEqual(ensureBootAutostartOnStart(h.install(), h.env), { action: "created", state: "linger_required" });
  const message = bootAutostartMessage("linger_required", "u");
  assert.match(message, /not enabled yet[\s\S]*sudo loginctl enable-linger u/);
  // Host Preferences / service:update result (completed update).
  const operation = { operation_id: "op-p494b", status: "update_complete", transaction_kind: "update_beta_and_restart",
    current_version: "1.6.0-beta.38", target_version: "1.6.0-beta.39", restart_attempted: true };
  const notice = bootAutostartUpdateNotice("linger_required", "u");
  assert.equal(notice, "Start at boot is not enabled yet: run sudo loginctl enable-linger u once on this server, then the Host starts by itself after a restart.");
  assert.equal(bootAutostartUpdateNotice("enabled", "u"), null);
  assert.equal(bootAutostartUpdateNotice("not_installed", "u"), null, "a removed item is not nagged about");
  const result = buildLifecycleResult({ operation, currentVersion: "1.6.0-beta.39", bootAutostartNotice: notice });
  assert.equal(result.headline, "Update complete");
  assert.deepEqual(result.details, ["Your Sessions were restored.", notice]);
  assert.match(result.details[1], /run sudo loginctl enable-linger u once/);
  // Restarts and failed updates do not carry it; no notice keeps the old result.
  assert.deepEqual(buildLifecycleResult({ operation: { ...operation, transaction_kind: "restart_only", status: "restart_complete" },
    currentVersion: "1.6.0-beta.39", bootAutostartNotice: notice }).details, ["Your Sessions were restored."]);
  assert.equal(buildLifecycleResult({ operation: { ...operation, status: "rolled_back" }, currentVersion: "1.6.0-beta.38",
    bootAutostartNotice: notice }).details.includes(notice), false);
  assert.deepEqual(buildLifecycleResult({ operation, currentVersion: "1.6.0-beta.39" }).details, ["Your Sessions were restored."]);
  // service:lifecycle-status prints the same sentence (running and stopped Host).
  assert.match(read("host-service/cli/run-host-lifecycle.mjs"), /boot_autostart_message: bootAutostartMessage\(bootAutostart\)/);
  assert.match(read("host-service/cli/linux-boot-autostart.mjs"), /"boot_autostart_message": \$\{JSON\.stringify\(bootAutostartMessage\(state\)\)\}/);
  assert.match(read("host-service/server.mjs"), /bootAutostartNotice = bootAutostartUpdateNotice\(bootAutostartStatus\(\)\)/);
});

test("a unit of the same name that Oysterun did not write is never touched by an update", (t) => {
  const h = preP494Host(t);
  mkdirSync(h.paths.unitDir, { recursive: true });
  writeFileSync(h.paths.unitPath, "[Service]\nExecStart=/usr/bin/true\n");
  assert.deepEqual(ensureBootAutostartOnStart(h.install(), h.env), { action: "foreign", state: "not_installed" });
  assert.equal(readFileSync(h.paths.unitPath, "utf8"), "[Service]\nExecStart=/usr/bin/true\n");
  assert.equal(existsSync(h.paths.wantsPath), false);
  assert.equal(h.record(), null);
  assert.deepEqual(h.calls, []);
});

test("macOS unchanged; Linux without systemd gets the clear message", (t) => {
  assert.equal(bootAutostartStatus({ platform: "darwin" }), null);
  const h = preP494Host(t);
  rmSync(h.env.systemdRunDir, { recursive: true });
  assert.deepEqual(ensureBootAutostartOnStart(h.install(), h.env), { action: "unsupported", state: "unsupported" });
  assert.equal(h.record(), null);
  assert.match(bootAutostartMessage("unsupported"), /does not support it \(no systemd\)[\s\S]*oysterun service:start/);
  assert.match(bootAutostartUpdateNotice("unsupported"), /not supported on this system \(no systemd\), so run oysterun service:start after each restart/);
  const start = read("tool_scripts/start_oysterun.sh");
  assert.match(start, /if is_linux && \[\[ "\$\{STACK_NAME\}" == production \]\]; then[\s\S]*?linux-boot-autostart\.mjs" start/);
});
