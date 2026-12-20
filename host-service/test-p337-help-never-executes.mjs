#!/usr/bin/env node
// P337: `--help`/`-h` only prints usage for setup, show-qr, onboard and every
// `oysterun <module> <action>`; it reads and writes no Host state, sends no
// request and starts no process. Setup rejects unknown and valueless
// arguments before any effect. Run only through the shared isolation runner.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PRODUCT_CLI_MODULES, PRODUCT_CLI_USAGE, parseCliArgv } from "./cli/product-cli.mjs";
import { BIND_USAGE, ONBOARD_USAGE, SETUP_USAGE, SHOW_QR_USAGE } from "./setup-cli-args.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const bin = join(repoRoot, "bin", "oysterun.mjs");

// Loaded into every CLI process (and its children) through NODE_OPTIONS.
// fetch always fails; child_process calls fail unless P337_ALLOW_SPAWN=1.
const PRELOAD = `
import fs from "node:fs";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const write = fs.writeFileSync;
const counts = { pid: process.pid, argv: process.argv.slice(1), fetch: 0, spawn: [] };
globalThis.fetch = async () => { counts.fetch += 1; throw new Error("P337 stub: fetch blocked"); };
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  const original = cp[name];
  cp[name] = function (...args) {
    counts.spawn.push(name + " " + String(args[0]));
    if (process.env.P337_ALLOW_SPAWN === "1") return original.apply(this, args);
    throw new Error("P337 stub: " + name + " blocked");
  };
}
syncBuiltinESMExports();
process.on("exit", () => write(process.env.P337_STUB_DIR + "/" + process.pid + ".json", JSON.stringify(counts)));
`;

function tree(root) {
  const out = {};
  if (!existsSync(root)) return out;
  const walk = (path) => {
    const st = lstatSync(path);
    const rel = relative(root, path) || ".";
    if (st.isDirectory()) {
      out[rel] = { type: "dir", mode: st.mode, mtimeMs: st.mtimeMs };
      for (const name of readdirSync(path).sort()) walk(join(path, name));
    } else {
      out[rel] = {
        type: st.isFile() ? "file" : "other", size: st.size, mtimeMs: st.mtimeMs,
        sha256: st.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : null,
      };
    }
  };
  walk(root);
  return out;
}

function fixture(t, { seedConfig = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "p337-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const configDir = join(root, "host");
  const stubs = join(root, "stubs");
  mkdirSync(home, { recursive: true });
  mkdirSync(stubs);
  if (seedConfig) {
    mkdirSync(configDir);
    writeFileSync(join(configDir, "config.json"), `${JSON.stringify({ port: 48337, managed_endpoint: "https://h-p337.tunnel.oysterun.com" })}\n`);
  }
  const preload = join(root, "preload.mjs");
  writeFileSync(preload, PRELOAD);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: join(root, "tmp"),
    CODEX_HOME: join(home, ".codex"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(root, "matrix", "media"),
    // A live Session's runtime env: without help these commands would send.
    // P702: an earlier Session's verifiable Managed origin (a loopback origin
    // without its listener binding is refused before any request).
    OYSTERUN_HOST_ORIGIN: "https://h-p337p337p337p337.tunnel.oysterun.com",
    OYSTERUN_CAPABILITY_TOKEN: "p337-capability",
    OYSTERUN_SESSION_ID: "p337-session",
    OYSTERUN_AGENT_ID: "p337-agent",
    NODE_OPTIONS: `--import=${preload}`,
    P337_STUB_DIR: stubs,
  };
  mkdirSync(env.TMPDIR);
  return { root, home, configDir, stubs, env };
}

function runNode(fx, args, { allowSpawn = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env: { ...fx.env, P337_ALLOW_SPAWN: allowSpawn ? "1" : "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

// Each case runs in its own fixture; returns the result plus every stubbed
// process's counts and the before/after trees.
async function runCase(t, args, options = {}) {
  const fx = fixture(t, options);
  const before = { home: tree(fx.home), config: tree(fx.configDir), configExists: existsSync(fx.configDir) };
  const result = await runNode(fx, args, options);
  const after = { home: tree(fx.home), config: tree(fx.configDir), configExists: existsSync(fx.configDir) };
  const processes = readdirSync(fx.stubs).map((name) => JSON.parse(readFileSync(join(fx.stubs, name), "utf8")));
  return { ...result, before, after, processes };
}

async function pool(items, limit, worker) {
  const queue = [...items];
  await Promise.all(Array.from({ length: limit }, async () => {
    while (queue.length) await worker(queue.shift());
  }));
}

function assertHelpOnly(label, run, usage) {
  assert.equal(run.status, 0, `${label}: exit ${run.status} ${run.stderr}`);
  assert.ok(run.stdout.includes(usage), `${label}: usage missing from stdout`);
  assert.equal(run.processes.length, 1, `${label}: exactly one process ran`);
  assert.equal(run.processes[0].fetch, 0, `${label}: fetch called`);
  assert.deepEqual(run.processes[0].spawn, [], `${label}: process spawned`);
  assert.deepEqual(run.after, run.before, `${label}: HOME or config tree changed`);
}

test("every product module action prints usage for --help and -h, before or after the action", async (t) => {
  // Coverage follows PRODUCT_CLI_MODULES: a new module needs a usage entry.
  assert.deepEqual([...PRODUCT_CLI_MODULES].sort(), Object.keys(PRODUCT_CLI_USAGE).sort());
  const cases = [];
  for (const module of PRODUCT_CLI_MODULES) {
    assert.ok(PRODUCT_CLI_USAGE[module].length > 0, `${module} has no usage`);
    // An unlisted action is covered too: help never depends on the action.
    for (const action of [...PRODUCT_CLI_USAGE[module].map(([name]) => name), "not-an-action"]) {
      const words = action.split(" ");
      for (const flag of ["--help", "-h"]) {
        cases.push({ module, action, args: [bin, module, ...words, flag] });
        cases.push({ module, action, args: [bin, module, flag, ...words] });
      }
    }
  }
  await pool(cases, 8, async ({ module, action, args }) => {
    const run = await runCase(t, args);
    const label = args.slice(1).join(" ");
    assertHelpOnly(label, run, `Usage: oysterun ${module} <action> [options]`);
    if (action !== "not-an-action") assert.ok(run.stdout.includes(`oysterun ${module} ${action}`), `${label}: action line missing`);
  });
});

test("the incident commands print usage only, with their real options present", async (t) => {
  for (const args of [
    ["sessions", "start", "--agent-id", "p337-agent", "--agent-folder", "/tmp/p337", "--provider", "codex", "--help"],
    ["chat", "send", "--session-id", "p337-target", "--text", "hello", "--help"],
    ["chat", "send", "--text", "--help"],
    ["chat", "send", "--text", "-h"],
    ["sessions", "start", "--agent-id", "p337-agent", "--json", "-h"],
    ["chat", "loop", "delete", "--loop-id", "p337-loop", "--dry-run", "-h"],
    ["sessions", "stop", "--session-id", "p337-target", "--confirm", "-h"],
    ["sessions", "interrupt", "--session-id", "p337-target", "--confirm", "--help"],
    ["sessions", "restart", "--session-id", "p337-target", "--confirm", "--help"],
  ]) {
    assertHelpOnly(args.join(" "), await runCase(t, [bin, ...args]), `Usage: oysterun ${args[0]} <action> [options]`);
  }
});

test("setup, show-qr and onboard print usage for --help and -h without starting a process", async (t) => {
  const cases = [
    [["setup", "--help"], SETUP_USAGE],
    [["setup", "-h"], SETUP_USAGE],
    [["setup", "--port", "48232", "--help"], SETUP_USAGE],
    [["setup", "--port", "--help"], SETUP_USAGE],
    [["setup", "--port", "-h"], SETUP_USAGE],
    [["setup", "--display-name", "-h"], SETUP_USAGE],
    [["setup", "--prot", "18802", "-h"], SETUP_USAGE],
    [["setup", "--local", "--help"], SETUP_USAGE],
    [["setup", "--non-interactive", "--service-stack", "p337", "-h"], SETUP_USAGE],
    [["show-qr", "--help"], SHOW_QR_USAGE],
    [["show-qr", "-h"], SHOW_QR_USAGE],
    [["bind", "--help"], BIND_USAGE],
    [["bind", "-h"], BIND_USAGE],
    [["bind", "--bogus", "-h"], BIND_USAGE],
    [["onboard", "--help"], ONBOARD_USAGE],
    [["onboard", "-h"], ONBOARD_USAGE],
    [["onboard", "--channel", "beta", "--help"], ONBOARD_USAGE],
    [["onboard", "--bogus", "-h"], ONBOARD_USAGE],
  ];
  await pool(cases, 6, async ([args, usage]) => {
    assertHelpOnly(args.join(" "), await runCase(t, [bin, ...args]), usage);
  });
  // The scripts themselves, as an Agent might run them from a checkout.
  for (const [args, usage] of [
    [[join(here, "setup.mjs"), "--help"], SETUP_USAGE],
    [[join(here, "setup.mjs"), "--release-setup", "-h"], SETUP_USAGE],
    [[join(here, "setup.mjs"), "--show-qr", "--help"], SHOW_QR_USAGE],
    [[join(here, "onboard.mjs"), "--help"], ONBOARD_USAGE],
  ]) {
    assertHelpOnly(args.join(" "), await runCase(t, args), usage);
  }
});

test("setup rejects unknown and valueless arguments, naming them, and creates nothing", async (t) => {
  for (const [args, message] of [
    [["setup", "--unknown"], /unknown setup argument: --unknown/],
    [["setup", "--prot", "18802"], /unknown setup argument: --prot/],
    [["setup", "--port"], /--port requires a port number/],
    [["setup", "--port", "--non-interactive"], /--port requires a port number/],
    [["setup", "--display-name"], /--display-name requires a name/],
    [["setup", "--service-stack"], /--service-stack requires a stack name/],
    [["show-qr", "--bogus"], /unknown setup argument: --bogus/],
  ]) {
    const label = args.join(" ");
    // The real setup.mjs child runs, with fetch still stubbed.
    const run = await runCase(t, [bin, ...args], { allowSpawn: true, seedConfig: false });
    assert.notEqual(run.status, 0, label);
    assert.match(`${run.stdout}${run.stderr}`, message, label);
    assert.equal(run.after.configExists, false, `${label}: config folder created`);
    assert.deepEqual(run.after.home, run.before.home, `${label}: HOME changed`);
    assert.equal(run.processes.reduce((sum, entry) => sum + entry.fetch, 0), 0, `${label}: fetch called`);
    const childSpawns = run.processes.filter((entry) => !entry.argv[0].endsWith("bin/oysterun.mjs")).flatMap((entry) => entry.spawn);
    assert.deepEqual(childSpawns, [], `${label}: setup started a process`);
  }
});

test("top-level and uninstall help are unchanged and start nothing", async (t) => {
  assertHelpOnly("--help", await runCase(t, [bin, "--help"]), "oysterun <module> <action> [options]");
  assertHelpOnly("help", await runCase(t, [bin, "help"]), "oysterun <module> <action> [options]");
  assertHelpOnly("uninstall --help", await runCase(t, [bin, "uninstall", "--help"]), "Oysterun uninstall");
});

test("controls: without help the same stubs observe the request and the process", async (t) => {
  for (const args of [
    ["sessions", "list"],
    ["chat", "send", "--text=--help"],
    ["chat", "send", "--text=-h"],
  ]) {
    const run = await runCase(t, [bin, ...args]);
    assert.notEqual(run.status, 0, args.join(" "));
    assert.equal(run.processes[0].fetch, 1, `${args.join(" ")}: an option value is not help`);
  }
  const service = await runCase(t, [bin, "service:status"]);
  assert.notEqual(service.status, 0);
  assert.ok(service.processes[0].spawn.some((call) => call.includes("oysterun_release_service.sh")), "service:status reaches the spawn stub");
});

test("parseCliArgv treats help as a flag that never consumes a value", () => {
  assert.deepEqual(parseCliArgv(["sessions", "--help", "start"]), { positionals: ["sessions", "start"], options: { help: true } });
  assert.deepEqual(parseCliArgv(["sessions", "-h", "start"]), { positionals: ["sessions", "start"], options: { help: true } });
  assert.equal(parseCliArgv(["chat", "send", "--text=--help"]).options.help, undefined);
  assert.deepEqual(parseCliArgv(["chat", "send", "--text", "-h"]).options, { text: true, help: true });
  assert.deepEqual(parseCliArgv(["sessions", "stop", "--confirm", "-h"]).options, { confirm: true, help: true });
  assert.deepEqual(parseCliArgv(["chat", "send", "--text=-h"]).options, { text: "-h" });
  assert.deepEqual(parseCliArgv(["chat", "send", "--", "--help"]).positionals, ["chat", "send", "--help"]);
});
