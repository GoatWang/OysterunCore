// P494 item 2: Linux start-at-boot item. Offline only: temporary HOME, fake
// systemd and linger directories and a recording command stub; never runs
// systemctl, loginctl, a Host or an installer.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOOT_UNIT_NAME,
  bootAutostartMessage,
  bootAutostartPaths,
  bootAutostartStatus,
  installBootAutostart,
  lingerCommand,
  bootAutostartRecordPath,
  ensureBootAutostartOnStart,
  removeBootAutostart,
  renderBootUnit,
} from "./linux-boot-autostart.mjs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

function fixture(t, { systemd = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "p494-boot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const homeDir = join(root, "home");
  const systemdRunDir = join(root, "run-systemd-system");
  const lingerDir = join(root, "linger");
  mkdirSync(homeDir);
  mkdirSync(lingerDir);
  if (systemd) mkdirSync(systemdRunDir);
  const calls = [];
  const run = (command, args) => { calls.push([command, ...args].join(" ")); return { status: 0 }; };
  const options = {
    homeDir,
    nodeBin: "/opt/node-v22/bin/node",
    packageRoot: "/home/u/.local/npm/lib/node_modules/oysterun",
    configDir: join(homeDir, ".oysterun"),
  };
  const env = { run, userName: "u", systemdRunDir, lingerDir };
  const status = () => bootAutostartStatus({ platform: "linux", homeDir, userName: "u", systemdRunDir, lingerDir });
  return { root, homeDir, lingerDir, calls, options, env, status, paths: bootAutostartPaths({ homeDir }) };
}

test("the unit runs the start lifecycle once at boot for this install", () => {
  const unit = renderBootUnit({ ...{ homeDir: "/home/u", nodeBin: "/opt/n%/node", packageRoot: "/pkg", configDir: "/home/u/.oysterun" } });
  assert.match(unit, /^# Managed by Oysterun \(P494\)/);
  assert.match(unit, /^ConditionPathExists=\/var\/lib\/systemd\/linger\/%u$/m, "never at a login without linger");
  assert.match(unit, /^Type=oneshot$/m);
  assert.match(unit, /^KillMode=process$/m);
  assert.match(unit, /^ExecStart=\/bin\/bash \/pkg\/tool_scripts\/start_oysterun\.sh --stack production$/m);
  assert.match(unit, /^Environment="OYSTERUN_CONFIG_DIR=\/home\/u\/\.oysterun"$/m);
  assert.match(unit, /^Environment="OYSTERUN_STACK=production"$/m);
  assert.match(unit, /^Environment="OYSTERUN_NODE_BIN=\/opt\/n%%\/node"$/m, "systemd % specifiers are escaped");
  assert.match(unit, /^WantedBy=default\.target$/m);
  // P758: like the macOS LaunchAgent (P659), only the Node's folder and the fixed system folders.
  assert.match(
    unit,
    /^Environment="PATH=\/opt\/n%%:\/opt\/homebrew\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin:\/usr\/sbin:\/sbin"$/m,
    "no provider folder is recorded in the boot item"
  );
  assert.doesNotMatch(unit, /service:start|show-qr/, "no login QR in the journal");
  assert.throws(() => renderBootUnit({ homeDir: "/home/u", nodeBin: "node", packageRoot: "/pkg", configDir: "/c" }), /absolute/);
  assert.throws(() => renderBootUnit({ homeDir: "/home/u", nodeBin: "/n", packageRoot: "/pkg\nExecStart=/bin/evil", configDir: "/c" }), /single line/);
});

test("Setup on systemd Linux installs the item and turns on linger when allowed", (t) => {
  const f = fixture(t);
  // The stub stands for an allowed `loginctl enable-linger`: it creates the flag.
  f.env.run = (command, args) => {
    f.calls.push([command, ...args].join(" "));
    if (command === "loginctl") writeFileSync(join(f.lingerDir, "u"), "");
    return { status: 0 };
  };
  assert.equal(f.status(), "not_installed");
  assert.equal(installBootAutostart(f.options, f.env), "enabled");
  assert.equal(readlinkSync(f.paths.wantsPath), f.paths.unitPath);
  assert.equal(lstatSync(f.paths.unitPath).mode & 0o777, 0o600);
  assert.deepEqual(f.calls, ["systemctl --user daemon-reload", "loginctl --no-ask-password enable-linger"]);
  assert.equal(f.status(), "enabled");
  // Running it again (reinstall) changes nothing and does not ask for linger again.
  f.calls.length = 0;
  assert.equal(installBootAutostart(f.options, f.env), "enabled");
  assert.deepEqual(f.calls, []);
});

test("linger not allowed: not enabled, with the exact one-time command; enabled after it runs", (t) => {
  const f = fixture(t);
  assert.equal(installBootAutostart(f.options, f.env), "linger_required");
  assert.ok(f.calls.includes("loginctl --no-ask-password enable-linger"));
  assert.equal(lingerCommand("u"), "sudo loginctl enable-linger u");
  assert.match(bootAutostartMessage("linger_required", "u"), /not enabled yet[\s\S]*sudo loginctl enable-linger u/);
  writeFileSync(join(f.lingerDir, "u"), ""); // the administrator ran the command
  assert.equal(f.status(), "enabled");
});

test("Linux without systemd: unsupported, nothing written, a clear message", (t) => {
  const f = fixture(t, { systemd: false });
  assert.equal(installBootAutostart(f.options, f.env), "unsupported");
  assert.equal(existsSync(f.paths.unitPath), false);
  assert.deepEqual(f.calls, []);
  assert.equal(f.status(), "unsupported");
  assert.match(bootAutostartMessage("unsupported"), /does not support[\s\S]*oysterun service:start/);
  assert.deepEqual(ensureBootAutostartOnStart(f.options, f.env), { action: "unsupported", state: "unsupported" });
  assert.equal(existsSync(f.paths.unitPath), false);
  assert.equal(existsSync(bootAutostartRecordPath(f.options.configDir)), false);
});

test("each later start refreshes an installed item for the current install", (t) => {
  const f = fixture(t);
  installBootAutostart(f.options, f.env);
  assert.equal(JSON.parse(readFileSync(bootAutostartRecordPath(f.options.configDir), "utf8")).created_by, "setup");
  f.calls.length = 0;
  assert.equal(ensureBootAutostartOnStart(f.options, f.env).action, "unchanged", "same install: no rewrite");
  assert.deepEqual(f.calls, []);
  const updated = { ...f.options, nodeBin: "/opt/node-v24/bin/node" };
  assert.equal(ensureBootAutostartOnStart(updated, f.env).action, "refreshed");
  assert.match(readFileSync(f.paths.unitPath, "utf8"), /OYSTERUN_NODE_BIN=\/opt\/node-v24\/bin\/node/);
  assert.match(readFileSync(f.paths.unitPath, "utf8"), /^Environment="PATH=\/opt\/node-v24\/bin:\/opt\/homebrew\/bin:/m);
  assert.deepEqual(f.calls, ["systemctl --user daemon-reload"], "no linger request on a refresh");
});

test("a unit with the same name that Oysterun did not write is never changed", (t) => {
  const f = fixture(t);
  mkdirSync(f.paths.unitDir, { recursive: true });
  writeFileSync(f.paths.unitPath, "[Service]\nExecStart=/usr/bin/true\n");
  assert.throws(() => installBootAutostart(f.options, f.env), /not managed by Oysterun/);
  assert.deepEqual(ensureBootAutostartOnStart(f.options, f.env), { action: "foreign", state: "not_installed" });
  assert.equal(existsSync(f.paths.wantsPath), false);
  assert.equal(existsSync(bootAutostartRecordPath(f.options.configDir)), false);
  assert.deepEqual(f.calls, []);
  assert.throws(() => removeBootAutostart({ homeDir: f.homeDir }, f.env), /not managed by Oysterun/);
  assert.equal(readFileSync(f.paths.unitPath, "utf8"), "[Service]\nExecStart=/usr/bin/true\n");
  assert.equal(f.status(), "not_installed");
});

test("uninstall removes the item and leaves linger as it is", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.lingerDir, "u"), "");
  installBootAutostart(f.options, f.env);
  f.calls.length = 0;
  assert.equal(removeBootAutostart({ homeDir: f.homeDir }, f.env), true);
  assert.equal(existsSync(f.paths.unitPath), false);
  assert.equal(existsSync(f.paths.wantsPath), false);
  assert.equal(existsSync(join(f.lingerDir, "u")), true);
  assert.deepEqual(f.calls, ["systemctl --user daemon-reload"]);
  assert.equal(f.status(), "not_installed");
  assert.equal(removeBootAutostart({ homeDir: f.homeDir }, f.env), false);
  assert.equal(BOOT_UNIT_NAME, "oysterun-host.service");
});

test("macOS is not affected: no state, and every caller is Linux-only", () => {
  assert.equal(bootAutostartStatus({ platform: "darwin" }), null);
  const install = read("tool_scripts/install_oysterun_launch_agents.sh");
  assert.match(install, /if ! is_macos; then[\s\S]*?if \[\[ "\$\{STACK_NAME\}" == production \]\]; then\s+# P494[^\n]*\n\s+"\$\{NODE_BIN\}" "\$\{ROOT_DIR\}\/host-service\/cli\/linux-boot-autostart\.mjs" install[\s\S]*?\n    return\n  fi\n\n  local plist_path/);
  const uninstall = read("tool_scripts/uninstall_oysterun_launch_agents.sh");
  assert.match(uninstall, /if ! is_macos; then[\s\S]*?linux-boot-autostart\.mjs" remove[\s\S]*?continue\n  fi/);
  const start = read("tool_scripts/start_oysterun.sh");
  assert.match(start, /if is_linux && \[\[ "\$\{STACK_NAME\}" == production \]\]; then[\s\S]*?linux-boot-autostart\.mjs" start[\s\S]*?\|\|\s+echo "\[oysterun-service\] warning/);
  const release = read("tool_scripts/oysterun_release_service.sh");
  assert.match(release, /if is_linux; then\s+boot_autostart_fields="\$\("\$\(resolve_bootstrap_node_command_path\)" "\$\{ROOT_DIR\}\/host-service\/cli\/linux-boot-autostart\.mjs" status-fields\)"/);
  const lifecycle = read("host-service/cli/run-host-lifecycle.mjs");
  assert.match(lifecycle, /\.\.\.\(bootAutostart \? \{ boot_autostart: bootAutostart, boot_autostart_message: bootAutostartMessage\(bootAutostart\) \} : \{\}\)/);
  const cli = read("host-service/cli/linux-boot-autostart.mjs");
  assert.match(cli, /if \(process\.platform !== "linux"\) throw/);
  for (const file of ["host-service/setup.mjs", "host-service/onboard.mjs"]) {
    assert.match(read(file), /bootAutostartStatus\(\);\s+if \((state|bootAutostart)\) console\.log/, file);
  }
  const manifest = read("tool_scripts/oysterun_npm_package_manifest.mjs");
  assert.match(manifest, /"host-service\/linux-boot-autostart\.mjs"/);
  assert.match(manifest, /"host-service\/cli\/linux-boot-autostart\.mjs"/);
});
