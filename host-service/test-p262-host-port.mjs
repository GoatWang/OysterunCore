// Offline target resolution only: never invokes a service, installer or HTTP.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { parseHostPort, resolveUserHostPort, readUserHostPort } from "./host-port-resolution.mjs";
import { userHostDatabasePaths, assertReinstallHolder, assertReinstallSupervisor, assertReinstallPlist, assertHostStateHolder } from "./installer-reinstall-bindings.mjs";

test("strict port input rejects truncation, out-of-range and coerced values", () => {
  for (const value of [0, 65536, -1, 1.1, "123abc", "", "1.5", null, true, {}, []]) {
    assert.equal(parseHostPort(value), null, String(value));
  }
  for (const value of [1, 8802, 49362, 65535, "49362"]) assert.equal(parseHostPort(value), Number(value));
});
test("fresh default, explicit desired config and bounded legacy runtime are distinct", () => {
  assert.equal(resolveUserHostPort(), 8802);
  assert.equal(resolveUserHostPort({ config: { port: 49362 } }), 49362);
  assert.throws(() => resolveUserHostPort({ config: {} }), /no bound runtime/);
  const runtime = { port: 49362, config_dir: "/fixture/config", stack_name: "production", launch_label: "com.oysterun.host" };
  assert.equal(resolveUserHostPort({ config: {}, runtime, configDir: "/fixture/config" }), 49362);
  for (const mutation of [{ config_dir: "/foreign" }, { stack_name: "staging" }, { launch_label: "foreign" }, { port: "invalid" }]) {
    assert.throws(() => resolveUserHostPort({ config: {}, runtime: { ...runtime, ...mutation }, configDir: "/fixture/config" }), /no bound runtime/);
  }
});
test("actual Bash production resolver handles compact JSON and preserves developer maps", () => {
  const root = mkdtempSync(join(tmpdir(), "p262-port-offline-"));
  try {
    const dir = join(root, ".oysterun");
    mkdirSync(dir);
    const path = join(dir, "config.json");
    const source = new URL("../tool_scripts/oysterun_service_common.sh", import.meta.url).pathname;
    const run = (stack) => spawnSync("/bin/bash", ["--noprofile", "--norc", "-eu", "-c",
      'source "$1"; STACK_NAME="$2"; configure_stack_runtime; printf "%s" "$HOST_PORT"', "bash", source, stack],
    { env: { HOME: root, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", OYSTERUN_NODE_BIN: process.execPath }, encoding: "utf8" });
    assert.equal(run("production").stdout, "8802");
    writeFileSync(path, '{"port":49362,"external_url":"https://example.test:443"}');
    const before = readFileSync(path, "utf8");
    assert.equal(run("production").stdout, "49362");
    assert.equal(readFileSync(path, "utf8"), before);
    // Only production keeps a fixed port; former fixed stacks resolve as custom stacks without one.
    for (const stack of ["staging", "test1", "test2", "test3", "test4"]) {
      const result = run(stack);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "");
    }
    writeFileSync(path, '{"port":"123oops"}');
    const invalid = run("production");
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /Invalid Host config port/);
    writeFileSync(path, '{}');
    assert.notEqual(run("production").status, 0);
    writeFileSync(path, 'null');
    assert.match(run("production").stderr, /Invalid Host config or runtime object/);
    rmSync(path);
    mkdirSync(join(dir, "run"));
    writeFileSync(join(dir, "run", "oysterun-host.pid"), "1234");
    assert.match(run("production").stderr, /Existing Host service has no config/);
  } finally { rmSync(root, { recursive: true }); }
});
test("live runtime disagreement fails before returning a contact target", async () => {
  const root = mkdtempSync(join(tmpdir(), "p262-runtime-offline-"));
  // P652: the live owner must be a Host process (server.mjs); a PID reused by another program does not block.
  mkdirSync(join(root, "host-service"));
  writeFileSync(join(root, "host-service", "server.mjs"), "setInterval(() => {}, 1000);\n");
  const host = spawn(process.execPath, [join(root, "host-service", "server.mjs")], { cwd: join(root, "host-service"), stdio: "ignore" });
  await new Promise((resolve, reject) => { host.once("spawn", resolve); host.once("error", reject); });
  try {
    const configPath = join(root, "config.json"), runtimePath = join(root, "runtime.json");
    writeFileSync(configPath, JSON.stringify({ port: 49362 }));
    const runtime = { pid: host.pid, port: 8802, config_dir: root, stack_name: "production", launch_label: "com.oysterun.host" };
    writeFileSync(runtimePath, JSON.stringify(runtime));
    assert.throws(() => readUserHostPort({ configPath, runtimePath, configDir: root }), /running service disagree/);
    writeFileSync(runtimePath, JSON.stringify({ ...runtime, port: 49362 }));
    assert.equal(readUserHostPort({ configPath, runtimePath, configDir: root }), 49362);
    writeFileSync(runtimePath, JSON.stringify({ ...runtime, pid: process.pid }));
    assert.equal(readUserHostPort({ configPath, runtimePath, configDir: root }), 49362);
  } finally { host.kill("SIGKILL"); rmSync(root, { recursive: true }); }
});

test("reinstall sees sidecar-only foreign Host holders and preserves their files", () => {
  const root = mkdtempSync(join(tmpdir(), "p262-sidecar-offline-"));
  try {
    mkdirSync(join(root, "matrix"));
    const wal = join(root, "matrix", "homeserver.sqlite-wal");
    writeFileSync(wal, "retained sidecar fixture");
    assert.deepEqual(userHostDatabasePaths(root).filter(existsSync), [wal]);
    assert.throws(() => assertReinstallHolder({ pid: 262 }, { pid: 263, command: "node /foreign/host-service/server.mjs" }), /Another Host process/);
    assert.equal(readFileSync(wal, "utf8"), "retained sidecar fixture");
  } finally { rmSync(root, { recursive: true }); }
});

test("reinstall distinguishes launchd supervisor from its server child and rejects positional spoofing", () => {
  const root = mkdtempSync(join(tmpdir(), "p262-supervisor-offline-"));
  try {
    const hostDir = join(root, "host-service"); mkdirSync(hostDir);
    const runtime = { pid: 262, ppid: 261, repo_root: root, host_dir: hostDir };
    const observation = { pid: 261, childPpid: 261, command: `/bin/bash ${root}/tool_scripts/run_oysterun_host.sh --stack production`, cwd: hostDir };
    assert.doesNotThrow(() => assertReinstallSupervisor(runtime, observation));
    assert.throws(() => assertReinstallSupervisor(runtime, { ...observation, childPpid: 259 }), /supervisor does not own/);
    assert.throws(() => assertReinstallSupervisor(runtime, { ...observation, command: "/bin/bash /foreign/tool_scripts/run_oysterun_host.sh" }), /supervisor does not own/);
    const plist = { Label: "com.oysterun.host", ProgramArguments: [`${root}/tool_scripts/run_oysterun_host.sh`, "--stack", "production"], WorkingDirectory: root };
    const geometry = { activePackage: root, configDir: root, userHome: root };
    assert.doesNotThrow(() => assertReinstallPlist(plist, geometry));
    assert.throws(() => assertReinstallPlist({ ...plist, ProgramArguments: ["/foreign/executable", ...plist.ProgramArguments] }, geometry), /does not bind/);
  } finally { rmSync(root, { recursive: true }); }
});

test("Matrix holder paths share storage geometry for host folders and explicit overrides", async () => {
  const { routeCMatrixJsonStoragePath, routeCMatrixSQLiteStoragePath } = await import("./routec-matrix-storage-paths.mjs");
  assert.equal(routeCMatrixJsonStoragePath("/task/host"), "/task/matrix/homeserver.db");
  assert.equal(routeCMatrixSQLiteStoragePath("/custom/arbitrary.json"), "/custom/homeserver.sqlite");
  assert.deepEqual(userHostDatabasePaths("/task/host", "/custom/arbitrary.json"), [
    "/task/host/oysterun.sqlite", "/task/host/oysterun.sqlite-wal", "/task/host/oysterun.sqlite-shm",
    "/custom/arbitrary.json", "/custom/arbitrary.json-wal", "/custom/arbitrary.json-shm",
    "/custom/homeserver.sqlite", "/custom/homeserver.sqlite-wal", "/custom/homeserver.sqlite-shm",
  ]);
});

test("discovered SQLite holders must bind the exact selected runtime before stop", () => {
  const root = mkdtempSync(join(tmpdir(), "p262-holder-binding-"));
  try {
    mkdirSync(join(root, "host-service"));
    const runtime = { pid: 262, config_dir: root, repo_root: root, host_dir: join(root, "host-service"), stack_name: "production" };
    const observation = { pid: 262, command: "node server.mjs", cwd: runtime.host_dir, configDir: root, activePackage: root, stackName: "production" };
    assert.doesNotThrow(() => assertHostStateHolder(runtime, observation));
    assert.doesNotThrow(() => assertHostStateHolder({ ...runtime, stack_name: null }, observation));
    assert.throws(() => assertHostStateHolder(runtime, { ...observation, pid: 263 }), /not the selected Host/);
    assert.throws(() => assertHostStateHolder(runtime, { ...observation, stackName: "staging" }), /not the selected Host/);
    assert.throws(() => assertHostStateHolder({ ...runtime, repo_root: "/foreign" }, observation));
  } finally { rmSync(root, { recursive: true }); }
});
