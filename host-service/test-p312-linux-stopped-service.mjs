// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { hostStoragePath } from "./storage-layout.mjs";
import { initializeHostStorage } from "./storage-migration.mjs";
import {
  confirmStoppedContinuityService,
  confirmStoppedPidFileService,
  resolvePidFileServiceBinding,
} from "../tool_scripts/oysterun_continuity_transaction.mjs";

function tempRoot(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "oysterun-p312-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function withPlatform(t, platform) {
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...original, value: platform });
  t.after(() => Object.defineProperty(process, "platform", original));
}

function deadPid() {
  const child = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  return Number(child.stdout);
}

function writeFile(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

// Custom task stack in the new P299 storage generation.
function customStack(t, { port = 49412, stack = "p312_task" } = {}) {
  const root = tempRoot(t);
  const stacksDir = join(root, "stacks");
  const configDir = join(stacksDir, stack, "host");
  mkdirSync(configDir, { recursive: true });
  initializeHostStorage(configDir, { binding: { scope: "p312_custom_stack", port } });
  writeFile(hostStoragePath(configDir, "config.json"), JSON.stringify({ port }, null, 2));
  const env = { ...process.env, HOME: join(root, "home"), OYSTERUN_STACKS_DIR: stacksDir };
  const receipt = { baseline: { host: { stack, port, config_dir: configDir } } };
  const runDir = join(stacksDir, stack, "run");
  return { root, env, receipt, configDir, pidFile: join(runDir, `oysterun-host-${stack}.pid`),
    originFile: join(runDir, `oysterun-host-${stack}.origin.tsv`) };
}

// Linux disposable VM default stack: production under the guest HOME.
function productionStack(t, { port = 49413 } = {}) {
  const root = tempRoot(t);
  const home = join(root, "home");
  const configDir = join(home, ".oysterun");
  mkdirSync(configDir, { recursive: true });
  initializeHostStorage(configDir, { binding: { scope: "p312_guest_production", port } });
  writeFile(hostStoragePath(configDir, "config.json"), JSON.stringify({ port }, null, 2));
  const env = { ...process.env, HOME: home };
  delete env.OYSTERUN_STACKS_DIR;
  const receipt = { baseline: { host: { stack: "production", port, config_dir: configDir } } };
  return { root, env, receipt, configDir };
}

const fixedBinding = (f) => () => ({ pidFile: f.pidFile, originFile: f.originFile });
const origin = (pid) => `key\tvalue\nstarted_at_utc\t2026-10-17T00:00:00Z\nhost_pid\t${pid}\n`;

test("P312 canonical resolver binds the exact custom stack pid-file service in new storage", (t) => {
  const f = customStack(t);
  assert.deepEqual(resolvePidFileServiceBinding(f.receipt.baseline.host, { env: f.env }),
    { pidFile: f.pidFile, originFile: f.originFile });
});

test("P312 canonical resolver binds guest production to the new P299 runtime pid paths", (t) => {
  const f = productionStack(t);
  const binding = resolvePidFileServiceBinding(f.receipt.baseline.host, { env: f.env });
  assert.deepEqual(binding, {
    pidFile: hostStoragePath(f.configDir, "run/oysterun-host.pid"),
    originFile: hostStoragePath(f.configDir, "run/oysterun-host.origin.tsv"),
  });
  assert.match(binding.pidFile, /\/runtime\/pids\/oysterun-host\.pid$/);
});

for (const [name, mutate] of [
  ["another config directory", (host, f) => { host.config_dir = join(f.root, "elsewhere"); }],
  ["another port", (host) => { host.port += 1; }],
  ["another stack", (host) => { host.stack = "p312_other"; }],
  ["the Mac production Host", (host) => { host.stack = "production"; host.port = 8802; }],
  ["the Mac production folder", (host) => { host.config_dir = "/Users/example/.oysterun"; }],
]) {
  test(`P312 resolver rejects ${name} instead of reading its service files`, (t) => {
    const f = customStack(t);
    const host = { ...f.receipt.baseline.host };
    mutate(host, f);
    assert.equal(resolvePidFileServiceBinding(host, { env: f.env }), null);
    assert.equal(confirmStoppedPidFileService({ baseline: { host } },
      { resolveBinding: (h) => resolvePidFileServiceBinding(h, { env: f.env }) }), false);
  });
}

test("P312 guest production cannot be redirected to a different production folder", (t) => {
  const f = productionStack(t);
  const host = { ...f.receipt.baseline.host, config_dir: "/Users/example/.oysterun", port: 8802 };
  assert.equal(resolvePidFileServiceBinding(host, { env: f.env }), null);
});

for (const [name, files, expected] of [
  ["absent pid and origin files", {}, true],
  ["a stale pid file", { pid: () => String(deadPid()) }, true],
  ["a stale origin Host pid", { origin: () => origin(deadPid()) }, true],
  ["an empty pid file", { pid: () => "\n" }, true],
  ["a live pid file process", { pid: () => String(process.pid) }, false],
  ["a live origin Host pid", { origin: () => origin(process.pid) }, false],
  ["a malformed pid file", { pid: () => "12x" }, false],
  ["a malformed origin Host pid", { origin: () => origin("-1") }, false],
]) {
  test(`P312 pid-file stopped proof with ${name} is ${expected}`, (t) => {
    const f = customStack(t);
    if (files.pid) writeFile(f.pidFile, files.pid());
    if (files.origin) writeFile(f.originFile, files.origin());
    assert.equal(confirmStoppedPidFileService(f.receipt, { resolveBinding: fixedBinding(f) }), expected);
  });
}

test("P312 unresolved binding fails closed", () => {
  assert.equal(confirmStoppedPidFileService({ baseline: { host: { stack: "x", port: 1, config_dir: "/x" } } },
    { resolveBinding: () => null }), false);
});

test("P312 Linux continuity proof requires no listener and the stopped pid-file service", (t) => {
  withPlatform(t, "linux");
  const f = customStack(t);
  const resolvePidFileBinding = (host) => resolvePidFileServiceBinding(host, { env: f.env });
  writeFile(f.pidFile, String(deadPid()));
  assert.equal(confirmStoppedContinuityService(f.receipt, { inspectListener: () => [], resolvePidFileBinding }), true);
  assert.equal(confirmStoppedContinuityService(f.receipt, { inspectListener: () => [4242], resolvePidFileBinding }), false);
  writeFile(f.pidFile, String(process.pid));
  assert.equal(confirmStoppedContinuityService(f.receipt, { inspectListener: () => [], resolvePidFileBinding }), false);
});

test("P312 Linux continuity proof rejects an unsafe stack before resolving files", (t) => {
  withPlatform(t, "linux");
  let resolved = 0;
  const receipt = { baseline: { host: { stack: "../production", port: 49414, config_dir: "/x" } } };
  assert.equal(confirmStoppedContinuityService(receipt,
    { inspectListener: () => [], resolvePidFileBinding: () => { resolved += 1; return {}; } }), false);
  assert.equal(resolved, 0);
});

test("P312 macOS continuity proof is unchanged and never consults the pid-file service", (t) => {
  if (process.platform !== "darwin") return t.skip("launchctl proof requires macOS");
  const f = customStack(t, { stack: "p312_absent_launchd_job" });
  writeFile(f.pidFile, String(process.pid));
  let resolved = 0;
  const resolvePidFileBinding = () => { resolved += 1; return fixedBinding(f)(); };
  // A live pid-file process does not change the launchd not-found proof.
  assert.equal(confirmStoppedContinuityService(f.receipt, { inspectListener: () => [], resolvePidFileBinding }), true);
  assert.equal(confirmStoppedContinuityService(f.receipt, { inspectListener: () => [4242], resolvePidFileBinding }), false);
  assert.equal(resolved, 0);
});

test("P312 unsupported platforms keep refusing", (t) => {
  withPlatform(t, "win32");
  const f = customStack(t);
  assert.equal(confirmStoppedContinuityService(f.receipt, { inspectListener: () => [], resolvePidFileBinding: fixedBinding(f) }), false);
});
