// P652 (Owner 2026-11-23 "全部這一輪"): a stopped Host could not start because its retained PID (run/host-runtime.json
// or the stack pid file) had been reused by another program (seen: /usr/libexec/feedbackd) and process.kill(pid, 0)
// read that as "still running". Offline: fixture processes only; never touches a real Host, launchd or HTTP.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { retainedHostPidState, recordedLifecycleProcessState, processStartUtc } from "./host-process-identity.mjs";
import { getUpdateOperationStatePath, readUpdateOperationState, writeUpdateOperationState } from "./update-reminder-state.mjs";
import { lifecycleOwnerAbsent } from "./initial-preflight-recovery.mjs";
import { readFileSync } from "node:fs";
import { assertStorageLifecycleQuiescent } from "./storage-lifecycle.mjs";
import { assertStoppedUserHostPackageReplacement } from "./stopped-user-host-package.mjs";
import { hostStoragePath } from "./storage-layout.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p652-pid-reuse-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configDir = join(root, ".oysterun");
  const packageRoot = join(root, "package");
  const hostDir = join(packageRoot, "host-service");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(hostDir, { recursive: true });
  writeFileSync(join(hostDir, "server.mjs"), "setInterval(() => {}, 1000);\n");
  const runDir = join(root, "run");
  mkdirSync(runDir);
  const binding = {
    root: configDir,
    stack: "production",
    port: 49652,
    package_root: packageRoot,
    pid_file: join(runDir, "oysterun-host.pid"),
    runtime_path: join(runDir, "host-runtime.json"),
    matrix_path: join(root, "matrix", "routec-matrix.json"),
  };
  const runtimeFor = (pid) => ({
    pid, port: 49652, config_dir: configDir, stack_name: "production",
    repo_root: packageRoot, host_dir: hostDir,
  });
  return { root, configDir, packageRoot, hostDir, binding, runtimeFor };
}

async function startProcess(t, args, cwd) {
  const child = spawn(process.execPath, args, { cwd, stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  return child;
}
const startHost = (t, hostDir) => startProcess(t, [join(hostDir, "server.mjs")], hostDir);
const startStranger = (t, cwd) => startProcess(t, ["-e", "setInterval(() => {}, 1000)"], cwd);

async function deadPid(t) {
  const child = await startStranger(t, tmpdir());
  const pid = child.pid;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  return pid;
}

test("retainedHostPidState: absent, a Host process, a reused PID, another user's process", async (t) => {
  const f = fixture(t);
  assert.equal(retainedHostPidState(await deadPid(t), f.hostDir), "absent");
  const host = await startHost(t, f.hostDir);
  assert.equal(retainedHostPidState(host.pid, f.hostDir), "host");
  const stranger = await startStranger(t, f.root);
  assert.equal(retainedHostPidState(stranger.pid, f.hostDir), "other");
  const otherHostDir = join(f.root, "other-package", "host-service");
  mkdirSync(otherHostDir, { recursive: true });
  writeFileSync(join(otherHostDir, "server.mjs"), "setInterval(() => {}, 1000);\n");
  // A server.mjs in another folder stays "host" (mid-update the running Host's cwd moves with its previous package).
  const otherHost = await startHost(t, otherHostDir);
  assert.equal(retainedHostPidState(otherHost.pid, f.hostDir), "host");
  // A process of another user answers EPERM; it is not this user's Host.
  const eperm = () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); };
  assert.equal(retainedHostPidState(1, f.hostDir, { probe: eperm, identity: () => ({ command: "/usr/libexec/feedbackd", cwd: null }) }), "other");
  // server.mjs whose folder cannot be read stays "host".
  assert.equal(retainedHostPidState(1, f.hostDir, { probe: () => true, identity: () => ({ command: "node server.mjs", cwd: null }) }), "host");
  // Verifier F1: a live PID whose identity cannot be read (ps fails or gives nothing) is refused as this Host.
  assert.equal(retainedHostPidState(stranger.pid, f.hostDir, { identity: () => null }), "host");
  assert.equal(retainedHostPidState(1, f.hostDir, { probe: eperm, identity: () => null }), "host");
  // ...unless the process exited in between: then it is absent.
  let probes = 0;
  const exitsAfterFirstProbe = () => {
    probes += 1;
    if (probes > 1) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
  };
  assert.equal(retainedHostPidState(1, f.hostDir, { probe: exitsAfterFirstProbe, identity: () => null }), "absent");
  assert.throws(() => retainedHostPidState(0, f.hostDir), /Invalid retained Host process identity/);
  process.kill(stranger.pid, 0); // never signalled
});

test("storage lifecycle: a PID reused by another program does not block a stopped Host's start", async (t) => {
  const f = fixture(t);
  // No retained records.
  assertStorageLifecycleQuiescent(f.configDir, f.binding);
  // The reproduction: both records name a live program that is not this Host.
  const stranger = await startStranger(t, f.root);
  writeFileSync(f.binding.pid_file, `${stranger.pid}\n`);
  writeFileSync(f.binding.runtime_path, JSON.stringify(f.runtimeFor(stranger.pid)));
  assertStorageLifecycleQuiescent(f.configDir, f.binding);
  process.kill(stranger.pid, 0);
  // A dead PID (crash, reboot) is stopped as before.
  const dead = await deadPid(t);
  writeFileSync(f.binding.pid_file, `${dead}\n`);
  writeFileSync(f.binding.runtime_path, JSON.stringify(f.runtimeFor(dead)));
  assertStorageLifecycleQuiescent(f.configDir, f.binding);
});

test("storage lifecycle: this Host's own live process still blocks, from either record", async (t) => {
  const f = fixture(t);
  const host = await startHost(t, f.hostDir);
  writeFileSync(f.binding.runtime_path, JSON.stringify(f.runtimeFor(host.pid)));
  assert.throws(() => assertStorageLifecycleQuiescent(f.configDir, f.binding),
    /Host storage migration requires the selected Host to be stopped/);
  rmSync(f.binding.runtime_path);
  writeFileSync(f.binding.pid_file, `${host.pid}\n`);
  assert.throws(() => assertStorageLifecycleQuiescent(f.configDir, f.binding),
    /Host storage migration requires the selected Host to be stopped/);
  // A runtime record of another storage target is still refused before any PID reading.
  rmSync(f.binding.pid_file);
  writeFileSync(f.binding.runtime_path, JSON.stringify({ ...f.runtimeFor(host.pid), port: 1 }));
  assert.throws(() => assertStorageLifecycleQuiescent(f.configDir, f.binding), /belongs to another storage target/);
});

test("package replacement: a reused retained PID is a stopped Host; this Host's process is not", async (t) => {
  const f = fixture(t);
  const runtimePath = hostStoragePath(f.configDir, "run", "host-runtime.json");
  mkdirSync(join(runtimePath, ".."), { recursive: true });
  const noHolders = { inspect: () => ({ status: 1, stdout: "", stderr: "" }) };
  const stranger = await startStranger(t, f.root);
  writeFileSync(runtimePath, JSON.stringify(f.runtimeFor(stranger.pid)));
  assertStoppedUserHostPackageReplacement(f.configDir, noHolders);
  const host = await startHost(t, f.hostDir);
  writeFileSync(runtimePath, JSON.stringify(f.runtimeFor(host.pid)));
  assert.throws(() => assertStoppedUserHostPackageReplacement(f.configDir, noHolders), /not proven stopped/);
});

// Update path (Manager review 2026-11-23): an update runner or lifecycle owner PID reused by another program must not
// keep an update "in progress" (server.mjs runner/owner checks, initial-preflight owner absence, staged recovery).
async function lifecycleFixture(t) {
  const f = fixture(t);
  const scripts = join(f.root, "tool_scripts");
  mkdirSync(scripts);
  writeFileSync(join(scripts, "oysterun_update_restart_runner.mjs"), "setInterval(() => {}, 1000);\n");
  const startRunner = () => startProcess(t, [join(scripts, "oysterun_update_restart_runner.mjs")], scripts);
  const write = (patch) => writeUpdateOperationState({
    ...readUpdateOperationState({ configDir: f.configDir }), operation_id: "p652-update", status: "installing",
    running: true, ...patch,
  }, { configDir: f.configDir });
  return { ...f, startRunner, write };
}

test("update runner and lifecycle owner: absent, the recorded process, a reused PID", async (t) => {
  const f = await lifecycleFixture(t);
  // Absent: no PID, or a PID no process has.
  assert.equal(recordedLifecycleProcessState(f.write({ runner_pid: null }), "runner"), "absent");
  assert.equal(recordedLifecycleProcessState(f.write({ runner_pid: await deadPid(t) }), "runner"), "absent");
  // Own: recording a PID stores that process's start time; it is running while that process runs.
  const runner = await f.startRunner();
  const host = await startHost(t, f.hostDir);
  let op = f.write({ runner_pid: runner.pid, lifecycle_owner_pid: host.pid });
  assert.deepEqual(op.runner_identity, { pid: runner.pid, start_utc: processStartUtc(runner.pid), start_utc_encoding: "ps_lstart_C_TZ_UTC_v1" });
  assert.equal(readUpdateOperationState({ configDir: f.configDir }).lifecycle_owner_identity.pid, host.pid);
  assert.equal(recordedLifecycleProcessState(op, "runner"), "running");
  assert.equal(recordedLifecycleProcessState(op, "lifecycle_owner"), "running");
  assert.equal(lifecycleOwnerAbsent(op), false);
  // Reused: the recorded PID now runs another program, started later (ps start times have one-second resolution).
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const stranger = await startStranger(t, f.root);
  assert.notEqual(processStartUtc(stranger.pid), processStartUtc(runner.pid));
  const reused = (role) => ({ ...op, [`${role}_pid`]: stranger.pid,
    [`${role}_identity`]: { ...op[`${role}_identity`], pid: stranger.pid } });
  assert.equal(recordedLifecycleProcessState(reused("runner"), "runner"), "other");
  assert.equal(recordedLifecycleProcessState(reused("lifecycle_owner"), "lifecycle_owner"), "other");
  assert.equal(lifecycleOwnerAbsent(reused("lifecycle_owner")), true);
  // A later write with the same PID keeps the stored start time; it never adopts the process now holding the PID.
  writeFileSync(getUpdateOperationStatePath(f.configDir), JSON.stringify(reused("runner")));
  op = f.write({ status: "restart_runner_started" });
  assert.equal(op.runner_identity.start_utc, processStartUtc(runner.pid));
  assert.equal(recordedLifecycleProcessState(op, "runner"), "other");
  // Another user's process (EPERM) is not this Host's runner.
  const eperm = () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); };
  assert.equal(recordedLifecycleProcessState({ runner_pid: 1 }, "runner", { probe: eperm }), "other");
  process.kill(stranger.pid, 0); // never signalled
});

test("records written before the start time identify the runner and owner by command line", async (t) => {
  const f = await lifecycleFixture(t);
  const runner = await f.startRunner();
  const host = await startHost(t, f.hostDir);
  const stranger = await startStranger(t, f.root);
  assert.equal(recordedLifecycleProcessState({ runner_pid: runner.pid }, "runner"), "running");
  assert.equal(recordedLifecycleProcessState({ lifecycle_owner_pid: host.pid }, "lifecycle_owner"), "running");
  assert.equal(recordedLifecycleProcessState({ runner_pid: stranger.pid }, "runner"), "other");
  assert.equal(recordedLifecycleProcessState({ lifecycle_owner_pid: stranger.pid }, "lifecycle_owner"), "other");
  // The runner is not a lifecycle owner and the Host is not a runner.
  assert.equal(recordedLifecycleProcessState({ runner_pid: host.pid }, "runner"), "other");
  // An identity record for another PID is ignored.
  const op = { runner_pid: runner.pid, runner_identity: { pid: stranger.pid, start_utc: "x", start_utc_encoding: "ps_lstart_C_TZ_UTC_v1" } };
  assert.equal(recordedLifecycleProcessState(op, "runner"), "running");
});

test("update and lifecycle readers use the recorded process identity", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const server = read("./server.mjs");
  assert.doesNotMatch(server, /isProcessRunning\(/);
  assert.match(server, /otherPidAlive\("runner"\) \|\| otherPidAlive\("lifecycle_owner"\)/);
  assert.match(read("./initial-preflight-recovery.mjs"), /ownerAbsent: lifecycleOwnerAbsent\(operation\)/);
  assert.match(read("./installer-recovery-guidance.mjs"), /!lifecycleOwnerAbsent\(operation\)/);
  assert.match(read("./cli/run-staged-lifecycle-recovery.mjs"), /runnerIsAlive = recordedRunnerIsAlive/);
});
