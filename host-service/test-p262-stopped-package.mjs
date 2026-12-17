// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { assertStoppedUserHostPackageReplacement } from "./stopped-user-host-package.mjs";
import { retainedHostPidState } from "./host-process-identity.mjs";

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), "p262-stopped-package-"));
  mkdirSync(join(root, "run"));
  return root;
};
const writeRuntime = (root, runtime) => writeFileSync(join(root, "run", "host-runtime.json"), JSON.stringify(runtime));

test("fresh and genuinely reaped retained Host permit package replacement", () => {
  const root = fixture();
  try {
    assertStoppedUserHostPackageReplacement(root);
    const reaped = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
    assert.equal(reaped.status, 0);
    writeRuntime(root, { pid: reaped.pid, config_dir: root, stack_name: "production" });
    assertStoppedUserHostPackageReplacement(root);
  } finally { rmSync(root, { recursive: true }); }
});

test("live retained Host PID rejects even without a service listener or database file", () => {
  const root = fixture();
  try {
    writeRuntime(root, { pid: process.pid, config_dir: root });
    const hostIdentity = () => ({ command: `${process.execPath} server.mjs`, cwd: null });
    assert.throws(() => assertStoppedUserHostPackageReplacement(root, {
      pidState: (pid, hostDir) => retainedHostPidState(pid, hostDir, { identity: hostIdentity }),
    }), /not proven stopped/);
    // An inaccessible (EPERM) PID that runs server.mjs is still not proven stopped.
    const eperm = () => { throw Object.assign(new Error("inaccessible"), { code: "EPERM" }); };
    assert.throws(() => assertStoppedUserHostPackageReplacement(root, {
      pidState: (pid, hostDir) => retainedHostPidState(pid, hostDir, { probe: eperm, identity: hostIdentity }),
    }), /not proven stopped/);
    // P652: a PID reused by another program (this test runner, not server.mjs) is a stopped Host.
    assertStoppedUserHostPackageReplacement(root);
  } finally { rmSync(root, { recursive: true }); }
});

test("ambiguous retained runtime fails before any PID or database inspection", () => {
  const root = fixture();
  try {
    for (const runtime of [null, [], {}, { pid: 0, config_dir: root },
      { pid: 262, config_dir: "/foreign" }, { pid: 262, config_dir: root, stack_name: "staging" }]) {
      writeRuntime(root, runtime);
      assert.throws(() => assertStoppedUserHostPackageReplacement(root, {
        probePid: () => assert.fail("must not inspect an ambiguous PID"),
        inspect: () => assert.fail("must not inspect ambiguous runtime databases"),
      }), /ambiguous/);
    }
    writeFileSync(join(root, "run", "host-runtime.json"), "private_malformed_runtime_fixture");
    assert.throws(() => assertStoppedUserHostPackageReplacement(root), (error) => {
      assert.match(error.message, /runtime could not be read/);
      assert.doesNotMatch(error.message, /private_malformed_runtime_fixture/);
      return true;
    });
  } finally { rmSync(root, { recursive: true }); }
});

test("a real sidecar-only holder prevents replacement until its exact child is reaped", async () => {
  const root = fixture();
  mkdirSync(join(root, "matrix"));
  const wal = join(root, "matrix", "homeserver.sqlite-wal");
  writeFileSync(wal, "retained sidecar bytes");
  const child = spawn(process.execPath, ["-e", 'require("node:fs").openSync(process.argv[1],"r");process.send("opened");setInterval(()=>{},1000)', wal], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const exited = once(child, "exit");
  try {
    await once(child, "message");
    assert.throws(() => assertStoppedUserHostPackageReplacement(root), /database files are still in use/);
    assert.throws(() => assertStoppedUserHostPackageReplacement(root, {
      configuredMatrixPath: join(root, "unrelated", "empty.json"),
    }), /database files are still in use/);
    assert.equal(readFileSync(wal, "utf8"), "retained sidecar bytes");
    child.kill("SIGTERM");
    await exited;
    assertStoppedUserHostPackageReplacement(root);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await exited;
    rmSync(root, { recursive: true });
  }
});

test("Linux fuser fallback distinguishes no holders from a silent positive result", () => {
  const root = fixture();
  const database = join(root, "oysterun.sqlite");
  writeFileSync(database, "retained");
  try {
    const options = {
      platform: "linux",
      findTool: (paths) => paths.includes("/usr/bin/fuser") ? "/usr/bin/fuser" : undefined,
      inspect: (tool, args) => {
        assert.equal(tool, "/usr/bin/fuser");
        assert.deepEqual(args, ["-s", database]);
        return { status: 1, stdout: "", stderr: "" };
      },
    };
    assertStoppedUserHostPackageReplacement(root, options);
    assert.throws(() => assertStoppedUserHostPackageReplacement(root, {
      ...options, inspect: () => ({ status: 0, stdout: "", stderr: "" }),
    }), /database files are still in use/);
    assert.throws(() => assertStoppedUserHostPackageReplacement(root, {
      ...options, inspect: () => ({ status: 1, stdout: "", stderr: "permission denied" }),
    }), /inspection failed/);
  } finally { rmSync(root, { recursive: true }); }
});

test("failed or incomplete holder inspections preserve the package boundary", () => {
  const root = fixture();
  try {
    writeFileSync(join(root, "oysterun.sqlite"), "retained");
    for (const result of [
      { status: 2, stdout: "", stderr: "" },
      { status: 1, stdout: "", stderr: "permission denied" },
      { status: null, signal: "SIGTERM", stdout: "", stderr: "" },
      { status: 1, error: new Error("spawn failed"), stdout: "", stderr: "" },
      { status: 1 },
    ]) assert.throws(() => assertStoppedUserHostPackageReplacement(root, { inspect: () => result }), /inspection failed/);
    assert.equal(readFileSync(join(root, "oysterun.sqlite"), "utf8"), "retained");
  } finally { rmSync(root, { recursive: true }); }
});
