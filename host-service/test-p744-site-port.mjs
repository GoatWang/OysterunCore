// P744 C19 (Manager review 2026-12-07): the websites port is chosen once and kept in the Host config, never on a port
// another Oysterun Host on this machine is configured for. Two Hosts on adjacent ports (for example 8802 and 8803)
// both keep their Oysterun page and their websites. Real Hosts (P052 method) plus the allocator rules.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  allocateSitePort,
  assertSetupHostPortFree,
  chooseSetupSitePort,
  parseHostLaunchAgent,
  readKnownLocalHostPorts,
} from "./site-port.mjs";
import { hostStoragePath } from "./storage-layout.mjs";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p744p-"));
const stacksDir = join(tempHome, ".oysterun-stacks");
const browseRoot = join(tempHome, "browse");
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

const plist = (label, stack, port, stacks) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>/x/run_oysterun_host.sh</string><string>--stack</string><string>${stack}</string><string>--port</string><string>${port}</string></array>
<key>EnvironmentVariables</key><dict><key>OYSTERUN_STACKS_DIR</key><string>${stacks}</string></dict>
</dict></plist>`;

test("P744 allocator: skips other Hosts' Host and websites ports and busy ports; keeps none of its own", async () => {
  const known = { hostPorts: new Set([8803]), sitePorts: new Set([8804]) };
  assert.equal(await allocateSitePort({ port: 8802, known, isFree: async () => true }), 8805);
  assert.equal(await allocateSitePort({ port: 8802, known, isFree: async (p) => p !== 8805 }), 8806);
  assert.equal(await allocateSitePort({ port: 65535, known, isFree: async () => true }), null);
  assert.deepEqual(parseHostLaunchAgent(plist("com.oysterun.host.t1", "t1", 18971, "/s")), {
    label: "com.oysterun.host.t1", stack: "t1", port: 18971, env: { OYSTERUN_STACKS_DIR: "/s" },
  });
});

test("P744 known Hosts come from LaunchAgents and Host folders, without the Host itself", () => {
  const home = mkdtempSync(join(tmpdir(), "oysterun-p744k-"));
  try {
    const agents = join(home, "Library", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    const taskStacks = join(home, "tasks", "stacks");
    writeFileSync(join(agents, "com.oysterun.host.t1.plist"), plist("com.oysterun.host.t1", "t1", 18971, taskStacks));
    writeFileSync(join(agents, "com.oysterun.host.t2.plist"), plist("com.oysterun.host.t2", "t2", 18972, taskStacks));
    writeFileSync(join(agents, "com.other.plist"), plist("com.other", "x", 1234, taskStacks));
    for (const [stack, config] of [["t1", { port: 18971, site_port: 18980 }], ["t2", { port: 18972 }]]) {
      mkdirSync(join(taskStacks, stack, "host"), { recursive: true });
      writeFileSync(join(taskStacks, stack, "host", "config.json"), JSON.stringify(config));
    }
    const known = readKnownLocalHostPorts({ ownConfigDir: join(taskStacks, "t2", "host"), homeDir: home, env: {} });
    assert.deepEqual([...known.hostPorts].sort(), [18971]);
    assert.deepEqual([...known.sitePorts], [18980]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ── Two real Hosts on adjacent ports ──

async function freeRun(length) {
  for (;;) {
    const server = createServer();
    await new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
    const base = server.address().port;
    await new Promise((done) => server.close(done));
    if (base + length > 65535) continue;
    let ok = true;
    for (let p = base; p < base + length && ok; p++) {
      const probe = createServer();
      ok = await new Promise((done) => { probe.once("error", () => done(false)); probe.listen(p, "0.0.0.0", () => probe.close(() => done(true))); });
    }
    if (ok) return base;
  }
}

let configModules = 0;
async function writeHostConfigAt(configDir, values) {
  mkdirSync(configDir, { recursive: true });
  const original = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig, writeAccountBindingSummary } = await import(`./config.mjs?p744p=${(configModules += 1)}`);
  writeConfig(values);
  writeAccountBindingSummary({
    bound_provider: "google",
    bound_user_id: "test-owner",
    bound_email_display: "test@example.com",
    claimed_at: "2026-12-12T00:00:00Z",
  });
  if (original === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = original;
}

async function writeHostConfig(configDir, port) {
  mkdirSync(configDir, { recursive: true });
  const original = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig, writeAccountBindingSummary } = await import(`./config.mjs?p744p=${port}`);
  writeConfig({ port, default_browse_path: browseRoot });
  writeAccountBindingSummary({
    bound_provider: "google",
    bound_user_id: "test-owner",
    bound_email_display: "test@example.com",
    claimed_at: "2026-12-12T00:00:00Z",
  });
  if (original === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = original;
}

const children = [];
async function startHost(configDir, port) {
  return startHostWith({ configDir, port, home: tempHome, stacksDir });
}

async function startHostWith({ configDir, port, home, stacksDir: stacks }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("OYSTERUN_")) env[key] = value;
  Object.assign(env, {
    HOME: home, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_STACKS_DIR: stacks,
    OYSTERUN_REPO_ROOT: repoRoot, OYSTERUN_BOUNDARY_TEST: "1", OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
    OYSTERUN_BACKEND_URL: "http://127.0.0.1:1",
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  });
  const log = join(home, `host-${port}.log`);
  const handle = openSync(log, "a");
  const child = spawn(process.execPath, ["server.mjs"], { cwd: hostServiceDir, env, stdio: ["ignore", handle, handle] });
  closeSync(handle);
  children.push(child);
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return; } catch {}
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Host ${port} did not start:\n${readFileSync(log, "utf8")}`);
    await delay(100);
  }
}

test.after(async () => {
  for (const child of children) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(50);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }
  rmSync(tempHome, { recursive: true, force: true });
});

test("P744 C19: two Hosts on adjacent ports both keep their Oysterun page and their websites", async () => {
  const root = join(browseRoot, "p744-public", ".oysterun", "site");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(browseRoot, "p744-public", ".oysterun", "config.json"), JSON.stringify({ web: { access: "public" } }));
  writeFileSync(join(root, "index.html"), "<!doctype html><p>C19</p>");
  const base = await freeRun(6);
  const dirA = join(stacksDir, "a", "host");
  const dirB = join(stacksDir, "b", "host");
  await writeHostConfig(dirA, base);
  await writeHostConfig(dirB, base + 1);
  // A starts first while B is configured but stopped: A must not take B's Host port.
  await startHost(dirA, base);
  await startHost(dirB, base + 1);
  const configOf = (dir) => JSON.parse(readFileSync(hostStoragePath(dir, "config.json"), "utf8"));
  const siteA = configOf(dirA).site_port;
  const siteB = configOf(dirB).site_port;
  assert.ok(Number.isInteger(siteA) && Number.isInteger(siteB), `site_port kept in both configs: ${siteA} ${siteB}`);
  assert.ok(![base, base + 1, siteB].includes(siteA), `A websites port ${siteA}`);
  assert.ok(![base, base + 1, siteA].includes(siteB), `B websites port ${siteB}`);
  for (const [port, sitePort] of [[base, siteA], [base + 1, siteB]]) {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.status, "ok");
    assert.ok(health.site_origins.includes(`http://127.0.0.1:${sitePort}`), JSON.stringify(health.site_origins));
    const redirect = await fetch(`http://127.0.0.1:${port}/sites/p744-public/`, { redirect: "manual" });
    assert.equal(redirect.headers.get("location"), `http://127.0.0.1:${sitePort}/sites/p744-public/`);
    const page = await fetch(`http://127.0.0.1:${sitePort}/sites/p744-public/`);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).startsWith("<!doctype html><p>C19</p>"));
  }
});

test("P744 S1: Setup and first start with a stopped Host A known only by its LaunchAgent", async () => {
  // A fake HOME: Host A is installed (LaunchAgent com.oysterun.host.walka with its own stacks folder) and stopped.
  const home = mkdtempSync(join(tmpdir(), "oysterun-p744s1-"));
  try {
    const base = await freeRun(6);
    const aStacks = join(home, "task-a", "stacks");
    const agents = join(home, "Library", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "com.oysterun.host.walka.plist"), plist("com.oysterun.host.walka", "walka", base + 1, aStacks));
    await writeHostConfigAt(join(aStacks, "walka", "host"), { port: base + 1, site_port: base + 2 });
    const bDir = join(home, ".oysterun-stacks", "walkb", "host");
    const knownEnv = {};
    // (1) Setup refuses A's websites port as B's Host port (the step Setup runs: managedSetupPort).
    assert.throws(() => assertSetupHostPortFree({ port: base + 2, configDir: bDir, homeDir: home, env: knownEnv }),
      /websites port of another Oysterun Host/);
    assert.doesNotThrow(() => assertSetupHostPortFree({ port: base, configDir: bDir, homeDir: home, env: knownEnv }));
    // (2) Setup's websites port for B (managedSetupSitePort) skips A's Host and websites ports while A is stopped,
    // also when B's config still holds one of them.
    for (const currentSitePort of [undefined, base + 2, base + 1]) {
      const chosen = await chooseSetupSitePort({ port: base, currentSitePort, configDir: bDir, homeDir: home, env: knownEnv });
      assert.ok(![base, base + 1, base + 2].includes(chosen), `Setup chose ${chosen}`);
    }
    // (2) The first start of B without site_port, with the same HOME, keeps a port none of A's.
    await writeHostConfigAt(bDir, { port: base, default_browse_path: browseRoot });
    await startHostWith({ configDir: bDir, port: base, home, stacksDir: join(home, ".oysterun-stacks") });
    const hostB = children.at(-1);
    const sitePort = JSON.parse(readFileSync(hostStoragePath(bDir, "config.json"), "utf8")).site_port;
    assert.ok(Number.isInteger(sitePort) && ![base, base + 1, base + 2].includes(sitePort), `first start kept ${sitePort}`);
    const health = await (await fetch(`http://127.0.0.1:${base}/health`)).json();
    assert.ok(health.site_origins.includes(`http://127.0.0.1:${sitePort}`));
    hostB.kill("SIGTERM");
    for (let i = 0; i < 100 && hostB.exitCode === null; i++) await delay(50);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
