// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { TerminalSessionManager } from "./terminal-session-manager.mjs";

const run = promisify(execFile);
const root = mkdtempSync(join(tmpdir(), "oysterun-p451-"));
const shortRoot = join("/tmp", `oysterun-p451-${process.pid}`);
rmSync(shortRoot, { recursive: true, force: true });
symlinkSync(root, shortRoot);
const home = join(shortRoot, "home");
const socketRoot = join(home, ".otx");
mkdirSync(home, { recursive: true });

async function check(name, fn) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

const options = {
  homePath: home,
  socketRoot,
  sleepFn: async () => {},
  shellPath: "/bin/sh",
};
assert.equal(
  new TerminalSessionManager({
    homePath: home,
    socketRoot,
    configDir: join(home, ".oysterun-platform-shell"),
    sleepFn: async () => {},
  }).shellPath,
  process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash")
);
const managerA = new TerminalSessionManager({
  ...options,
  configDir: join(home, ".oysterun-a"),
});
const managerB = new TerminalSessionManager({
  ...options,
  configDir: join(home, ".oysterun-b"),
});

try {
  await check(
    "Hosts sharing ~/.otx use disjoint owned socket directories",
    async () => {
      const a = await managerA.startSession("alice", home);
      const b = await managerB.startSession("alice", home);
      assert.notEqual(managerA.socketRoot, managerB.socketRoot);
      assert.ok(managerA.getSessionRecord(a.terminal_id, "alice"));
      assert.equal(managerB.getSessionRecord(a.terminal_id, "alice"), null);
      assert.ok(managerB.getSessionRecord(b.terminal_id, "alice"));
    }
  );

  await check(
    "a new Host process reattaches the same tmux shell and exposes list metadata",
    async () => {
      const original = (await managerA.listSessions("alice"))[0];
      const restoredManager = new TerminalSessionManager({
        ...options,
        configDir: join(home, ".oysterun-a"),
      });
      const restored = await restoredManager.listSessions("alice");
      assert.equal(restored.length, 1);
      assert.equal(restored[0].terminal_id, original.terminal_id);
      assert.equal(restored[0].name, "Shell 1");
      assert.equal(restored[0].process_running, false);
      assert.equal(restored[0].device_count, 0);
    }
  );

  await check(
    "P451 registry records without slots receive distinct stable slots on update",
    async () => {
      const owner = "p451-update-owner";
      const first = await managerA.startSession(owner, home);
      const second = await managerA.startSession(owner, home, { createNew: true });
      for (const id of [first.terminal_id, second.terminal_id]) {
        const path = managerA.registryPath(managerA.getSessionRecord(id, owner));
        const metadata = JSON.parse(readFileSync(path, "utf8"));
        delete metadata.slot;
        writeFileSync(path, `${JSON.stringify(metadata)}\n`);
      }
      const restored = new TerminalSessionManager({ ...options, configDir: join(home, ".oysterun-a") });
      const listed = await restored.listSessions(owner);
      assert.deepEqual(listed.map((item) => item.slot).sort((a, b) => a - b), [1, 2]);
      assert.deepEqual(listed.map((item) => item.name).sort(), ["Shell 1", "Shell 2"]);
      assert.deepEqual(
        readdirSync(restored.socketRoot).filter((name) => name.endsWith(".terminal.json")).length >= 2,
        true
      );
      for (const terminal of listed) await restored.closeSession(terminal.terminal_id, owner);
    }
  );

  await check(
    "seven-day cleanup closes only idle, detached shells",
    async () => {
      const future = Date.now() + 8 * 24 * 60 * 60 * 1000;
      const cleanupManager = new TerminalSessionManager({
        ...options,
        configDir: join(home, ".oysterun-a"),
        nowFn: () => new Date(future),
      });
      const before = await cleanupManager.listSessions("alice");
      const receipt = await cleanupManager.cleanupIdleSessions();
      assert.deepEqual(receipt.closed, [before[0].terminal_id]);
      assert.deepEqual(await cleanupManager.listSessions("alice"), []);
    }
  );

  await check(
    "a running program is not removed by seven-day cleanup",
    async () => {
      const session = await managerB.listSessions("alice");
      const record = managerB.getSessionRecord(session[0].terminal_id, "alice");
      await managerB.runTmux(record, [
        "send-keys",
        "-t",
        record.target,
        "sleep 120",
        "C-m",
      ]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const futureManager = new TerminalSessionManager({
        ...options,
        configDir: join(home, ".oysterun-b"),
        nowFn: () => new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
      });
      assert.equal(
        (await futureManager.listSessions("alice"))[0].process_running,
        true
      );
      assert.deepEqual((await futureManager.cleanupIdleSessions()).closed, []);
    }
  );

  await check(
    "a shell exit automatically removes its tab",
    async () => {
      const owner = "exit-owner";
      const terminal = await managerB.startSession(owner, home);
      const record = managerB.getSessionRecord(terminal.terminal_id, owner);
      await managerB.runTmux(record, ["send-keys", "-t", record.target, "exit", "C-m"]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(await managerB.listSessions(owner), []);
    }
  );

  await check(
    "attached and idle detached shell exits are detected without a list request",
    async () => {
      for (const attached of [true, false]) {
        const owner = attached ? "attached-exit-owner" : "detached-exit-owner";
        const terminal = await managerB.startSession(owner, home);
        const record = managerB.getSessionRecord(terminal.terminal_id, owner);
        let client = null;
        if (attached) {
          client = await managerB.attachClient(record.id, owner, {
            cols: 80, rows: 24, sink: { output() {}, message() {}, closed() {} },
          });
        } else {
          managerB.scheduleRefresh(record, 10);
        }
        await managerB.runTmux(record, ["send-keys", "-t", record.target, "exit", "C-m"]);
        const limit = Date.now() + 2_500;
        while (record.state !== "closed" && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(record.state, "closed", `${attached ? "attached" : "detached"} shell is closed by Host poll`);
        client?.close();
      }
    }
  );

  await check(
    "one owner can open five shared tabs, the sixth is refused, and a closed slot is reused",
    async () => {
      const owner = "five-tabs-owner";
      const opened = [];
      for (let index = 0; index < 5; index += 1) {
        opened.push(await managerA.startSession(owner, home, { createNew: index > 0 }));
      }
      assert.deepEqual(opened.map((terminal) => terminal.slot), [1, 2, 3, 4, 5]);
      await assert.rejects(
        managerA.startSession(owner, home, { createNew: true }),
        /You can have 5 terminals/
      );
      await managerA.closeSession(opened[1].terminal_id, owner);
      const replacement = await managerA.startSession(owner, home, { createNew: true });
      assert.equal(replacement.slot, 2);
    }
  );

  await check(
    "two pages creating the fifth terminal concurrently still enforce the Host limit",
    async () => {
      const owner = "concurrent-limit-owner";
      for (let index = 0; index < 4; index += 1) {
        await managerA.startSession(owner, home, { createNew: index > 0 });
      }
      const results = await Promise.allSettled([
        managerA.startSession(owner, home, { createNew: true }),
        managerA.startSession(owner, home, { createNew: true }),
      ]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected").length, 1);
      assert.match(results.find((result) => result.status === "rejected").reason.message, /You can have 5 terminals/);
      assert.equal((await managerA.listSessions(owner)).length, 5);
    }
  );

  await check(
    "closing another terminal keeps current, opening one makes it current, and closing current selects a replacement",
    async () => {
      const current = await managerA.startSession("current-owner", home);
      const otherRecord = await managerA.createSession("current-owner", home);
      managerA.sessions.set(otherRecord.id, otherRecord);

      await managerA.closeSession(otherRecord.id, "current-owner");
      assert.equal(
        (await managerA.startSession("current-owner", home)).terminal_id,
        current.terminal_id,
        "closing a non-current terminal must not clear current"
      );

      const openedRecord = await managerA.createSession("current-owner", home);
      managerA.sessions.set(openedRecord.id, openedRecord);
      const sink = { output() {}, message() {}, closed() {} };
      const client = await managerA.attachClient(openedRecord.id, "current-owner", {
        cols: 80,
        rows: 24,
        sink,
      });
      assert.equal(
        (await managerA.startSession("current-owner", home)).terminal_id,
        openedRecord.id,
        "opening a terminal must make it current"
      );
      client.close();

      await managerA.closeSession(openedRecord.id, "current-owner");
      assert.equal(
        (await managerA.startSession("current-owner", home)).terminal_id,
        current.terminal_id,
        "closing current must select a deterministic available replacement"
      );
    }
  );

  await check(
    "default Host refuses an old socket without exact Host identity proof",
    async () => {
      const legacySocket = join(socketRoot, "deadbeef.sock");
      await run("tmux", [
        "-f",
        "/dev/null",
        "-S",
        legacySocket,
        "new-session",
        "-d",
        "-s",
        "oysterm-deadbeef",
        "/bin/sh",
      ]);
      const logs = [];
      const production = new TerminalSessionManager({
        ...options,
        configDir: join(home, ".oysterun"),
        logFn: (line) => logs.push(line),
      });
      assert.deepEqual(await production.listSessions("dashboard-admin"), []);
      assert.equal(logs.length, 1);
      assert.match(logs[0], /could not be proven/);
      await run("tmux", ["-f", "/dev/null", "-S", legacySocket, "kill-server"]);
    }
  );

  await check(
    "legacy adoption keeps every proven terminal even when older state exceeds five",
    async () => {
      const legacyHome = join(shortRoot, "legacy-home");
      const legacySockets = join(legacyHome, ".otx");
      const legacyConfig = join(legacyHome, ".oysterun");
      mkdirSync(legacySockets, { recursive: true });
      const paths = [];
      for (let index = 0; index < 6; index += 1) {
        const hex = `a11ce${String(index).padStart(3, "0")}`;
        const socket = join(legacySockets, `${hex}.sock`);
        const name = `oysterm-${hex}`;
        paths.push(socket);
        await run("tmux", ["-f", "/dev/null", "-S", socket, "new-session", "-d", "-s", name, "/bin/sh"]);
        await run("tmux", ["-f", "/dev/null", "-S", socket, "set-environment", "-g", "OYSTERUN_CONFIG_DIR", legacyConfig]);
        await run("tmux", ["-f", "/dev/null", "-S", socket, "set-environment", "-g", "OYSTERUN_TERMINAL_OWNER_ID", "legacy-six-owner"]);
        await run("tmux", ["-f", "/dev/null", "-S", socket, "set-environment", "-g", "OYSTERUN_TERMINAL_ID", `${hex}-0000-4000-8000-000000000000`]);
      }
      const legacyManager = new TerminalSessionManager({
        ...options,
        homePath: legacyHome,
        socketRoot: legacySockets,
        configDir: legacyConfig,
      });
      const listed = await legacyManager.listSessions("legacy-six-owner");
      assert.equal(listed.length, 6);
      assert.deepEqual(listed.map((item) => item.slot), [1, 2, 3, 4, 5, 6]);
      assert.equal(JSON.parse(readFileSync(join(legacyManager.socketRoot, ".p451-legacy-adoption.json"), "utf8")).adopted, 6);
      for (const terminal of listed) await legacyManager.closeSession(terminal.terminal_id, "legacy-six-owner");
      for (const socket of paths) await run("tmux", ["-f", "/dev/null", "-S", socket, "kill-server"]).catch(() => {});
    }
  );
} finally {
  for (const manager of [managerA, managerB]) {
    for (const session of [...manager.sessions.values()])
      await manager.closeSession(session.id, session.ownerId).catch(() => {});
  }
  rmSync(root, { recursive: true, force: true });
  rmSync(shortRoot, { force: true });
}
