// P494: after a reboot or kill -9 the retained Host runtime record still names
// a PID that no longer exists. Offline only: fixture processes and stub service
// scripts; never touches a real Host, installer, launchd or HTTP.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { boundUserHostPidOrNotRunning, readUserHostPort } from "./host-port-resolution.mjs";

const RESOLVER = new URL("../tool_scripts/resolve_user_host_port.mjs", import.meta.url).pathname;
const RELEASE_SERVICE = new URL("../tool_scripts/oysterun_release_service.sh", import.meta.url).pathname;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "p494-stale-pid-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configDir = join(root, ".oysterun");
  const repoRoot = join(root, "package");
  const hostDir = join(repoRoot, "host-service");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(hostDir, { recursive: true });
  writeFileSync(join(hostDir, "server.mjs"), "setInterval(() => {}, 1000);\n");
  const configPath = join(configDir, "config.json");
  const runtimePath = join(configDir, "host-runtime.json");
  writeFileSync(configPath, JSON.stringify({ port: 49494 }));
  const runtimeFor = (pid, extra = {}) => ({
    pid, port: 49494, config_dir: configDir, stack_name: "production", launch_label: "production",
    repo_root: repoRoot, host_dir: hostDir, ...extra,
  });
  const writeRuntime = (runtime) => writeFileSync(runtimePath, JSON.stringify(runtime));
  return { root, configDir, repoRoot, hostDir, configPath, runtimePath, runtimeFor, writeRuntime };
}

// A process shaped like the Host: `node .../server.mjs` with cwd host-service.
async function startFakeHost(t, hostDir) {
  const child = spawn(process.execPath, [join(hostDir, "server.mjs")], { cwd: hostDir, stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  return child;
}

// A PID that existed and is now gone, as after kill -9 or a reboot.
async function deadPid() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  await new Promise((resolve) => child.once("spawn", resolve));
  const pid = child.pid;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  return pid;
}

function runResolver(f) {
  return spawnSync(process.execPath, [RESOLVER, f.configPath, f.runtimePath, f.configDir, "process"], { encoding: "utf8" });
}

test("running Host: the bound PID is returned", async (t) => {
  const f = fixture(t);
  const host = await startFakeHost(t, f.hostDir);
  f.writeRuntime(f.runtimeFor(host.pid));
  assert.equal(boundUserHostPidOrNotRunning(f.runtimeFor(host.pid), f.configDir), host.pid);
  const result = runResolver(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, String(host.pid));
});

test("stopped Host with no runtime record or PID file is not running, without an error", (t) => {
  const f = fixture(t);
  assert.equal(boundUserHostPidOrNotRunning(null, f.configDir), null);
  assert.equal(existsSync(f.runtimePath), false);
  const result = runResolver(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("stale runtime PID after a reboot or kill -9 is not running, without kill ESRCH", async (t) => {
  const f = fixture(t);
  const pid = await deadPid();
  f.writeRuntime(f.runtimeFor(pid));
  assert.equal(boundUserHostPidOrNotRunning(f.runtimeFor(pid), f.configDir), null);
  const result = runResolver(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /ESRCH/);
  // Config without a port: the dead owner cannot prove the runtime port, so
  // every caller (config writes, Setup, the lifecycle resolver) still refuses
  // instead of reading "stopped" and persisting a guessed port (p262).
  writeFileSync(f.configPath, JSON.stringify({}));
  assert.throws(() => readUserHostPort({ configPath: f.configPath, runtimePath: f.runtimePath, configDir: f.configDir }), { code: "ESRCH" });
  const noPort = runResolver(f);
  assert.equal(noPort.status, 1);
  assert.equal(noPort.stdout, "");
  assert.match(noPort.stderr, /ESRCH/);
});

// P652 (Owner 2026-11-23): a PID that another program reused after a crash or reboot means the Host stopped; before
// P652 it was a mismatch, so the stopped Host could not start.
test("reused PID: a live process that is not our Host means the Host is not running", async (t) => {
  const f = fixture(t);
  const other = join(f.root, "other");
  mkdirSync(other);
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: other, stdio: "ignore" });
  t.after(() => { try { stranger.kill("SIGKILL"); } catch {} });
  await new Promise((resolve) => stranger.once("spawn", resolve));
  f.writeRuntime(f.runtimeFor(stranger.pid));
  assert.equal(boundUserHostPidOrNotRunning(f.runtimeFor(stranger.pid), f.configDir), null);
  const result = runResolver(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  // Config without a port: a stranger cannot prove the runtime port either, so callers still refuse (p262).
  writeFileSync(f.configPath, JSON.stringify({}));
  assert.throws(() => readUserHostPort({ configPath: f.configPath, runtimePath: f.runtimePath, configDir: f.configDir }),
    /does not match the retained Host package/);
  process.kill(stranger.pid, 0); // never signalled by the resolver
});

test("a dead PID does not relax the config, stack or package binding", async (t) => {
  const f = fixture(t);
  const pid = await deadPid();
  for (const mutation of [{ config_dir: "/foreign" }, { stack_name: "staging" }, { launch_label: "foreign" },
    { host_dir: "/elsewhere/host-service" }, { repo_root: null }]) {
    f.writeRuntime(f.runtimeFor(pid, mutation));
    assert.throws(() => boundUserHostPidOrNotRunning(f.runtimeFor(pid, mutation), f.configDir), /Cannot bind/, JSON.stringify(mutation));
    const result = runResolver(f);
    assert.equal(result.status, 1, JSON.stringify(mutation));
    assert.match(result.stderr, /Cannot bind/);
  }
  // A live runtime port that differs from config still fails; a dead one does not.
  writeFileSync(f.configPath, JSON.stringify({ port: 49495 }));
  f.writeRuntime(f.runtimeFor(pid));
  assert.equal(readUserHostPort({ configPath: f.configPath, runtimePath: f.runtimePath, configDir: f.configDir }), 49495);
  // P652: the live owner must be a Host process (server.mjs); a reused PID (this test runner) does not block.
  f.writeRuntime(f.runtimeFor(process.pid));
  assert.equal(readUserHostPort({ configPath: f.configPath, runtimePath: f.runtimePath, configDir: f.configDir }), 49495);
  const host = await startFakeHost(t, f.hostDir);
  f.writeRuntime(f.runtimeFor(host.pid));
  assert.throws(() => readUserHostPort({ configPath: f.configPath, runtimePath: f.runtimePath, configDir: f.configDir }), /running service disagree/);
});

// The release service routed through stub service scripts. The stub common
// file keeps the real resolver for the bound PID and records every script call.
function serviceFixture(t, f) {
  const scripts = join(f.root, "tool_scripts");
  mkdirSync(scripts);
  copyFileSync(RELEASE_SERVICE, join(scripts, "oysterun_release_service.sh"));
  const calls = join(f.root, "calls.log");
  writeFileSync(join(scripts, "oysterun_service_common.sh"), `
ROOT_DIR="${f.repoRoot}"; CONFIG_DIR="${f.configDir}"; CONFIG_PATH="${f.configPath}"; HOST_PORT=49494
parse_common_args() { :; }
configure_stack_runtime() { :; }
require_host_port_configured() { :; }
resolve_bound_user_host_pid() {
  "${process.execPath}" "${RESOLVER}" "${f.configPath}" "${f.runtimePath}" "${f.configDir}" process
}
ensure_port_listener_matches_expected_process() {
  [[ -z "\${FAKE_LISTENER:-}" || "\${FAKE_LISTENER}" == "\$2" ]] || { echo "listener mismatch" >&2; return 1; }
}
resolve_bootstrap_node_command_path() { echo node; }
# Linux adds boot_autostart to the stopped status (item 2); its own test covers it.
is_linux() { return 1; }
# Reached by both the lifecycle request and the login QR; stops there.
load_host_node_npm_lifecycle_bundle() { echo "bundle" >> "${calls}"; exit 0; }
`);
  for (const name of ["start_oysterun.sh", "restart_oysterun.sh"]) {
    const path = join(scripts, name);
    writeFileSync(path, `#!/usr/bin/env bash\necho "${name} $*" >> "${calls}"\n`);
    chmodSync(path, 0o755);
  }
  const run = (args, env = {}) => {
    const result = spawnSync("/bin/bash", [join(scripts, "oysterun_release_service.sh"), ...args], {
      encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: f.root, ...env },
    });
    const log = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : [];
    rmSync(calls, { force: true });
    return { ...result, calls: log };
  };
  return run;
}

test("service:lifecycle-status reports stopped for a missing or stale runtime PID", async (t) => {
  const f = fixture(t);
  const run = serviceFixture(t, f);
  for (const prepare of [() => {}, async () => f.writeRuntime(f.runtimeFor(await deadPid()))]) {
    await prepare();
    const result = run(["lifecycle-status"]);
    assert.equal(result.status, 0, result.stderr);
    const status = JSON.parse(result.stdout);
    assert.equal(status.status, "stopped");
    assert.equal(status.secret_fields_redacted, true);
    assert.equal(Object.hasOwn(status, "boot_autostart"), false, "no boot item state off Linux");
    assert.deepEqual(result.calls, []);
  }
  // A stray listener on the port is not a stopped Host.
  const listener = run(["lifecycle-status"], { FAKE_LISTENER: "4242" });
  assert.notEqual(listener.status, 0);
  assert.match(listener.stderr, /listener mismatch/);
});

test("service:restart of a stopped Host is service:start, with and without --restore-sessions", async (t) => {
  const f = fixture(t);
  const run = serviceFixture(t, f);
  f.writeRuntime(f.runtimeFor(await deadPid()));
  for (const args of [["restart"], ["restart", "--restore-sessions"]]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Host is not running; starting it/);
    assert.deepEqual(result.calls, ["start_oysterun.sh --stack production", "bundle"], args.join(" "));
  }
});

test("service:restart of a running Host keeps the existing restart paths", async (t) => {
  const f = fixture(t);
  const run = serviceFixture(t, f);
  const host = await startFakeHost(t, f.hostDir);
  f.writeRuntime(f.runtimeFor(host.pid));
  // P772 (f193a2ac7, Owner 2026-12-07): a restart the user asks for first asks the Host's Session-folder check (the
  // lifecycle bundle), then takes the same restart path; an update transaction's own restart is not asked.
  assert.deepEqual(run(["restart"], { FAKE_LISTENER: String(host.pid) }).calls,
    ["bundle", "restart_oysterun.sh --stack production", "bundle"]);
  assert.deepEqual(run(["restart"], { FAKE_LISTENER: String(host.pid), OYSTERUN_LIFECYCLE_OPERATION_ID: "op-p494-running" }).calls,
    ["restart_oysterun.sh --stack production", "bundle"]);
  assert.deepEqual(run(["restart", "--restore-sessions"], { FAKE_LISTENER: String(host.pid) }).calls, ["bundle"]);
  assert.deepEqual(run(["lifecycle-status"], { FAKE_LISTENER: String(host.pid) }).calls, ["bundle"]);
});

test("service:restart starts a Host whose PID was reused, and never inside an update transaction", async (t) => {
  const f = fixture(t);
  const run = serviceFixture(t, f);
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: f.root, stdio: "ignore" });
  t.after(() => { try { stranger.kill("SIGKILL"); } catch {} });
  await new Promise((resolve) => stranger.once("spawn", resolve));
  f.writeRuntime(f.runtimeFor(stranger.pid));
  // P652: a reused PID is a stopped Host, so restart starts it like any stopped Host; the stranger is never signalled.
  for (const args of [["restart"], ["restart", "--restore-sessions"]]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Host is not running; starting it/);
    assert.deepEqual(result.calls, ["start_oysterun.sh --stack production", "bundle"], args.join(" "));
  }
  const status = run(["lifecycle-status"]);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).status, "stopped");
  process.kill(stranger.pid, 0);
  // An update transaction's own restart keeps the receipt-bound restart path.
  f.writeRuntime(f.runtimeFor(await deadPid()));
  assert.deepEqual(run(["restart"], { OYSTERUN_LIFECYCLE_OPERATION_ID: "op-p494" }).calls,
    ["restart_oysterun.sh --stack production", "bundle"]);
  // Other lifecycle runs on a stopped Host fail plainly instead of with kill ESRCH.
  const update = run(["update", "--channel", "beta"]);
  assert.notEqual(update.status, 0);
  assert.match(update.stderr, /Host is not running; start it with 'oysterun service:start'/);
  assert.doesNotMatch(update.stderr, /ESRCH/);
});
