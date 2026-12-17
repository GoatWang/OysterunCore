import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// P769: a provider child that exits right after start (broken install, wrong version)
// must fail only its own Session, check or read. Writing to its closed stdin used to
// raise an unhandled EPIPE that stopped the whole Host.

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p769-"));
const workspace = join(root, "workspace");
mkdirSync(join(root, "config"), { recursive: true });
mkdirSync(workspace, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
test.after(() => rmSync(root, { recursive: true, force: true }));

const exitNow = join(root, "exit-now.mjs");
writeFileSync(exitNow, "process.exit(0);\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const exited = (proc) => proc.exitCode !== null || proc.signalCode !== null
  ? Promise.resolve() : new Promise((resolve) => proc.once("exit", resolve));

const { guardProviderChildStdin } = await import("./provider-child-stdin.mjs");
const { CodexAppServerAdapter } = await import("./adapters/codex-app-server-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");

// On Linux a write that meets the closed pipe of a provider that already exited is
// reported as an 'error' event (EPIPE) on the child's stdin stream (P759 VM). macOS does not
// reliably raise it for the same timing, so the tests emit that exact event on the real stream.
const epipe = () => Object.assign(new Error("write EPIPE"), { code: "EPIPE", errno: -32, syscall: "write" });

test("control: without the guard the stdin error stops the process (what stopped the Host)", () => {
  const script = `
    const { spawn } = require("node:child_process");
    const proc = spawn(process.execPath, [${JSON.stringify(exitNow)}], { stdio: ["pipe", "ignore", "ignore"] });
    proc.on("exit", () => {
      proc.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      setTimeout(() => console.log("survived"), 200);
    });`;
  const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 20000 });
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /EPIPE/);
  assert.doesNotMatch(result.stdout, /survived/);
});

test("the guard logs the error, stops only that child and the Host process continues", async () => {
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    const proc = spawn(process.execPath, [exitNow], { stdio: ["pipe", "ignore", "ignore"] });
    guardProviderChildStdin(proc, "p769-probe");
    guardProviderChildStdin(proc, "p769-probe");
    assert.equal(proc.stdin.listenerCount("error"), 1, "attached once");
    await exited(proc);
    proc.stdin.emit("error", epipe());
    await sleep(20);
  } finally {
    console.warn = warn;
  }
  assert.ok(warnings.some((line) => /^\[p769-probe\] provider stdin write failed \(EPIPE\)/.test(line)), warnings.join("\n"));
  // A child that is still running when its stdin fails is stopped, so its owner's exit path runs.
  const live = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: ["pipe", "ignore", "ignore"] });
  console.warn = () => {};
  try {
    guardProviderChildStdin(live, "p769-live");
    live.stdin.emit("error", epipe());
    await exited(live);
  } finally {
    console.warn = warn;
  }
  assert.equal(live.signalCode, "SIGTERM");
});

test("a Codex command that exits at start fails only its Session; another Session keeps working", async () => {
  const healthyLog = [];
  const fakeHealthy = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    const reply = (message) => proc.stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`));
    proc.stdin = {
      writable: true,
      write(chunk) {
        for (const line of String(chunk).split("\n").filter(Boolean)) {
          const request = JSON.parse(line);
          if (!("id" in request) || !request.method) continue;
          healthyLog.push(request.method);
          setTimeout(() => reply({ id: request.id, result: request.method === "thread/start" ? { thread: { id: "t-1" } } : {} }), 1);
        }
        return true;
      },
      end() { this.writable = false; },
    };
    proc.kill = () => queueMicrotask(() => proc.emit("exit", null, "SIGTERM"));
    return proc;
  };
  let broken = true;
  const codexAdapter = new CodexAppServerAdapter({
    command: process.execPath,
    spawnFn: (command, args, options) => broken
      ? spawn(process.execPath, [exitNow], { ...options, stdio: ["pipe", "pipe", "pipe"] })
      : fakeHealthy(),
  });
  const manager = new SessionManager({
    userLoginShellPath: readyUserLoginShellPath(),
    codexAdapter,
    getCurrentConfig: () => ({ claude_command: process.execPath, codex_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  broken = false;
  const healthy = manager.start({ agentId: "agent-ok", cwd: workspace, provider: "codex", sessionId: "ok", sessionName: "ok" });
  for (let i = 0; i < 200 && healthy._ready !== true; i++) await sleep(5);
  assert.equal(healthy._ready, true);

  broken = true;
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  let failing;
  try {
    failing = manager.start({ agentId: "agent-broken", cwd: workspace, provider: "codex", sessionId: "broken", sessionName: "broken" });
    failing.on("error", () => {});
    await exited(failing.proc);
    for (let i = 0; i < 100 && failing.alive !== false; i++) await sleep(10);
    // The write that met the closed pipe (Linux) arrives as an error on the real stream.
    failing.proc.stdin.emit("error", epipe());
    await sleep(20);
  } finally {
    console.warn = warn;
  }
  // The broken Session ended through its normal exit path and left the running list.
  assert.equal(failing.alive, false);
  assert.ok(!manager.getSession("broken"));
  // The Host process (this test process) is still here and the other Session still works.
  healthy.send("hello");
  for (let i = 0; i < 200 && !healthyLog.includes("turn/start"); i++) await sleep(5);
  assert.ok(healthyLog.includes("thread/start") && healthyLog.includes("turn/start"), healthyLog.join(","));
  await manager.killSession("ok");
});

test("every Host-spawned provider child attaches the guard where its owner takes the process", () => {
  const owners = {
    "adapters/codex-app-server-adapter.mjs": 1,
    "adapters/claude-code-adapter.mjs": 2,
    "adapters/grok-acp-adapter.mjs": 2,
    "adapters/opencode-acp-adapter.mjs": 2,
    "adapters/agy-acp-adapter.mjs": 2,
    "provider-startup-preflight.mjs": 1,
    "codex-model-discovery.mjs": 1,
    "claude-acp-model-discovery.mjs": 1,
    "grok-acp-model-discovery.mjs": 1,
    "opencode-acp-model-discovery.mjs": 1,
    "agy-acp-model-discovery.mjs": 1,
    "plan-limit-readers.mjs": 3,
  };
  for (const [file, count] of Object.entries(owners)) {
    const source = readFileSync(join(here, file), "utf8");
    assert.equal((source.match(/this\.proc = proc;[^\n]*\n\s*guardProviderChildStdin\(proc, /g) || []).length,
      (source.match(/this\.proc = proc;/g) || []).length, `${file}: every this.proc owner is guarded`);
    assert.equal((source.match(/guardProviderChildStdin\(proc, /g) || []).length, count, file);
  }
});
