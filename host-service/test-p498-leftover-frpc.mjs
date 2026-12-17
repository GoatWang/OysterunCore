// P498: a Host killed with SIGKILL can leave its frpc child running. Offline
// unit coverage only; all process identity, signals, and waits are injected.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopRecordedLeftoverFrpc } from "./frp-agent.mjs";

function fixture(t, pid = 49801) {
  const root = mkdtempSync(join(tmpdir(), "p498-leftover-frpc-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pidPath = join(root, "frpc.pid");
  const configPath = join(root, "host-a", "frpc.toml");
  writeFileSync(pidPath, `${pid}\n`);
  return { root, pid, pidPath, configPath };
}

test("same-config recorded leftover receives SIGTERM and is removed", async (t) => {
  const f = fixture(t);
  let running = true;
  const signals = [];
  const logs = [];
  const result = await stopRecordedLeftoverFrpc({
    pidPath: f.pidPath,
    configPath: f.configPath,
    readArgs: async () =>
      running ? ["/opt/frpc", "-c", f.configPath] : null,
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      running = false;
    },
    log: (line) => logs.push(line),
  });
  assert.deepEqual(result, { status: "stopped", pid: f.pid });
  assert.deepEqual(signals, [[f.pid, "SIGTERM"]]);
  assert.deepEqual(logs, [
    `[frp-agent] Stopped leftover managed Connector process (pid=${f.pid}, reason=same_config)`,
  ]);
  assert.throws(() => readFileSync(f.pidPath), { code: "ENOENT" });
});

test("another stack's frpc config is untouched", async (t) => {
  const f = fixture(t);
  const signals = [];
  const result = await stopRecordedLeftoverFrpc({
    pidPath: f.pidPath,
    configPath: f.configPath,
    readArgs: async () => ["/opt/frpc", "-c", join(f.root, "host-b", "frpc.toml")],
    signal: (...args) => signals.push(args),
  });
  assert.deepEqual(result, { status: "mismatch", pid: f.pid });
  assert.deepEqual(signals, []);
  assert.equal(readFileSync(f.pidPath, "utf8"), `${f.pid}\n`);
});

test("a reused recorded PID whose arguments mismatch is untouched", async (t) => {
  const f = fixture(t);
  const signals = [];
  const result = await stopRecordedLeftoverFrpc({
    pidPath: f.pidPath,
    configPath: f.configPath,
    readArgs: async () => ["/usr/bin/sleep", "300"],
    signal: (...args) => signals.push(args),
  });
  assert.deepEqual(result, { status: "mismatch", pid: f.pid });
  assert.deepEqual(signals, []);
});

test("a same-config leftover that ignores SIGTERM gets SIGKILL after the wait", async (t) => {
  const f = fixture(t);
  const signals = [];
  const waits = [];
  let killed = false;
  const result = await stopRecordedLeftoverFrpc({
    pidPath: f.pidPath,
    configPath: f.configPath,
    readArgs: async () =>
      killed ? null : ["/opt/frpc", "-c", f.configPath],
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      if (signal === "SIGKILL") killed = true;
    },
    wait: async (milliseconds) => {
      waits.push(milliseconds);
    },
    termTimeoutMs: 0,
    log: () => {},
  });
  assert.deepEqual(result, { status: "stopped", pid: f.pid });
  assert.deepEqual(signals, [
    [f.pid, "SIGTERM"],
    [f.pid, "SIGKILL"],
  ]);
  assert.deepEqual(waits, []);
});

test("PID reuse during the SIGTERM wait is not sent SIGKILL", async (t) => {
  const f = fixture(t);
  const signals = [];
  let reads = 0;
  const result = await stopRecordedLeftoverFrpc({
    pidPath: f.pidPath,
    configPath: f.configPath,
    readArgs: async () => {
      reads += 1;
      return reads < 3
        ? ["/opt/frpc", "-c", f.configPath]
        : ["/usr/bin/sleep", "300"];
    },
    signal: (pid, signal) => signals.push([pid, signal]),
    wait: async () => {},
    termTimeoutMs: 100,
    log: () => {},
  });
  assert.deepEqual(result, { status: "stopped", pid: f.pid });
  assert.deepEqual(signals, [[f.pid, "SIGTERM"]]);
});

test("no recorded leftover kills nothing", async (t) => {
  const f = fixture(t);
  rmSync(f.pidPath);
  const signals = [];
  const logs = [];
  const result = await stopRecordedLeftoverFrpc({
    pidPath: f.pidPath,
    configPath: f.configPath,
    readArgs: async () => assert.fail("must not inspect a process without a PID record"),
    signal: (...args) => signals.push(args),
    log: (line) => logs.push(line),
  });
  assert.deepEqual(result, { status: "absent" });
  assert.deepEqual(signals, []);
  assert.deepEqual(logs, []);
});

