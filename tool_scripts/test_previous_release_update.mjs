#!/usr/bin/env node
// P412 release check: install a published Oysterun release into an isolated
// task stack, create real data (Sessions, Matrix history, a Session callback
// and a never-messaged Claude-type Session whose room holds only Loop
// notices), then update it to the candidate package through the real
// Host-scheduled coordinator (`oysterun service:update`) from a loopback
// registry. Scenarios:
//   normal                  the update completes with no failed check.
//   forced_session_failure  every provider resume fails on the new Host. The
//                           result must be either the previous version running
//                           on the upgraded data or the new version kept; never
//                           a crash loop or an operation that blocks Sessions.
//   target_start_failure    a test-only repack of the candidate stops right
//                           after its startup storage migration, before any
//                           Host check: the update must end rolled_back with
//                           the previous release running stably on the data
//                           its fast SQLite recovery reverted.
// Provider CLIs are task fakes (tool_scripts/fixtures/p412_previous_release_update);
// the Claude-type Session uses the packaged claude-agent-acp runner.
//
// Isolation (.teamwork/workflows/phase_execution.md Production Isolation item 2):
// every child starts from an empty environment; the stack, prefix, npm cache,
// CLI profile and AgentFolder live under --task-root. HOME stays the invoking
// user's (a macOS stack's LaunchAgent must be where its lifecycle looks).

// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, platform, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(scriptDir, "fixtures", "p412_previous_release_update");
const UPSTREAM = "https://registry.npmjs.org";
const SCENARIOS = ["normal", "forced_session_failure", "target_start_failure"];
// The line in host-service/server.mjs after which every startup SQLite
// migration (including the callback store) has run.
const STARTUP_MIGRATED_MARKER = "const callbackStore = openDurableCallbackStore(STARTUP_MATRIX_STORAGE);";

function parseArgs(argv) {
  const args = { scenarios: SCENARIOS, channel: "beta", basePort: 39412,
    stackBase: 100000 + Math.floor(Math.random() * 800000), nodeBin: process.execPath, home: homedir(),
    updateTimeoutMs: 15 * 60_000 };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index], value = argv[index + 1];
    if (key === "--task-root") args.taskRoot = value;
    else if (key === "--previous-version") args.previousVersion = value;
    else if (key === "--candidate-tarball") args.candidateTarball = value;
    else if (key === "--scenarios") args.scenarios = value.split(",");
    else if (key === "--channel") args.channel = value;
    else if (key === "--base-port") args.basePort = Number(value);
    else if (key === "--stack-base") args.stackBase = Number(value);
    else if (key === "--node-bin") args.nodeBin = value;
    else if (key === "--report") args.report = value;
    else throw new Error(`unknown argument: ${key}`);
    index += 1;
  }
  for (const key of ["taskRoot", "previousVersion", "candidateTarball"]) {
    if (!args[key]) throw new Error(`--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required`);
  }
  for (const key of ["taskRoot", "candidateTarball", "nodeBin"]) {
    if (!isAbsolute(args[key])) throw new Error(`${key} must be an absolute path`);
  }
  if (args.scenarios.some((name) => !SCENARIOS.includes(name))) throw new Error(`scenarios: ${SCENARIOS.join(",")}`);
  if (!["beta", "latest"].includes(args.channel)) throw new Error("--channel must be beta or latest");
  assertTaskRootOutsideHostStorage(args.taskRoot, [args.home, homedir(), userInfo().homedir]);
  if (existsSync(args.taskRoot) && readdirSync(args.taskRoot).length) throw new Error("--task-root must be new or empty");
  return args;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function canonical(path) {
  // Resolve the deepest existing ancestor so a symlink cannot hide the target.
  let probe = resolve(path), rest = [];
  while (!existsSync(probe) && dirname(probe) !== probe) { rest.unshift(basename(probe)); probe = dirname(probe); }
  return join(realpathSync(probe), ...rest);
}

// The task root never lies in a Host's default storage (production
// ~/.oysterun, the default stacks folder ~/.oysterun-stacks), under HOME or
// under the account's real home when HOME points at a task folder.
export function assertTaskRootOutsideHostStorage(root, homes = [homedir(), userInfo().homedir]) {
  const target = canonical(root);
  const protectedRoots = [...new Set([homes].flat().filter(Boolean))]
    .flatMap((home) => [join(home, ".oysterun"), join(home, ".oysterun-stacks")]);
  for (const protectedRoot of protectedRoots) {
    const guarded = canonical(protectedRoot);
    if (target === guarded || target.startsWith(`${guarded}/`)) {
      throw new Error(`task root must not be inside ${protectedRoot}`);
    }
  }
  return target;
}

// A stack name must not collide with a stack the machine already knows.
function assertStackUnused(stack, env, home) {
  if (platform() !== "darwin") return;
  const label = `com.oysterun.host.${stack}`;
  const loaded = run("/bin/launchctl", ["print", `gui/${process.getuid()}/${label}`], { env, allowFailure: true });
  if (loaded.status === 0 || existsSync(join(home, "Library", "LaunchAgents", `${label}.plist`))) {
    throw new Error(`stack ${stack} already has a LaunchAgent; choose another --stack-base`);
  }
}

function run(command, argv, { env, cwd, timeout = 600_000, allowFailure = false } = {}) {
  const result = spawnSync(command, argv, { env, cwd, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error(`${basename(command)} ${argv.slice(0, 3).join(" ")} failed (${result.status}): ${(result.stderr || result.error?.message || "").slice(-2000)}`);
  }
  return result;
}

async function waitFor(label, check, timeoutMs, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch (error) { last = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${last ? `: ${last.message}` : ""}`);
}

// Release Tooling Drift (beta.51 pre-check): since P702 (first shipped in beta.50) a loopback CLI login is pinned to
// the Host's listener binding. A new scenario Host writes listener-identity/binding.json with host_id local-<pin> and
// rewrites it with its Cloud device id a few seconds after the first /health, when registration lands; a login saved
// before that is later refused ("Selected Host configuration does not match its listener"). Only this scenario's
// hostDir is read.
export function readPreviousListenerBinding(hostDir) {
  const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
  const binding = read(join(hostDir, "listener-identity", "binding.json"));
  const identity = read(join(hostDir, "credentials", "cloud_identity.json"));
  const registeredId = identity?.device_id || identity?.host_id || null;
  return { binding, registeredId, ready: Boolean(binding && registeredId && binding.host_id === registeredId) };
}

// Before the first login: a release without a listener binding (beta.49 and older: no cli_listener in /health and no
// binding.json) logs in at once; otherwise wait until the binding names the registered Host, and fail clearly (never
// log in early) when the scenario Host does not finish registration.
export async function waitForPreviousListenerBinding(hostDir, healthBody, { wait = waitFor, timeoutMs = 180_000 } = {}) {
  if (!healthBody?.cli_listener && !existsSync(join(hostDir, "listener-identity", "binding.json"))) return "no_listener_binding";
  try {
    await wait("previous Host listener binding", () => readPreviousListenerBinding(hostDir).ready, timeoutMs);
  } catch {
    let state = null;
    try { state = readPreviousListenerBinding(hostDir); } catch { /* reported as unreadable below */ }
    throw new Error(`previous Host listener binding did not reach its registered Host id within ${Math.round(timeoutMs / 1000)} s ` +
      `(binding host_id ${state?.binding?.host_id ?? "missing or unreadable"}, Cloud identity ${state?.registeredId ? "present" : "missing"}); ` +
      "the scenario Host did not finish Cloud registration, so no login was attempted");
  }
  return "registered";
}

export async function startSessionAfterModelRefresh(label, startSession, wait = waitFor) {
  const outcome = await wait(label, async () => {
    try {
      return { value: startSession() };
    } catch (error) {
      if (/No available models for [^.]+\. Refresh the provider model list and retry\./.test(error.message)) return null;
      return { error };
    }
  }, 120_000);
  if (outcome.error) throw outcome.error;
  return outcome.value;
}

function readTarballManifest(tarball, scratch, env) {
  mkdirSync(scratch, { recursive: true });
  run("/usr/bin/tar", ["-xzf", tarball, "-C", scratch, "package/package.json"], { env });
  return JSON.parse(readFileSync(join(scratch, "package/package.json"), "utf8"));
}

// Loopback npm registry: the candidate is served from its tarball; the rest is
// proxied read-only from the public registry so its dependencies install.
async function startRegistry({ tarball, manifest, previousVersion, channel }) {
  const bytes = readFileSync(tarball);
  const tarballPath = `/oysterun/-/oysterun-${manifest.version}.tgz`;
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://registry.invalid").pathname;
      if (req.method === "GET" && path === tarballPath) {
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length });
        return res.end(bytes);
      }
      const upstream = await fetch(`${UPSTREAM}${req.url}`, { headers: { accept: req.headers.accept || "application/json" } });
      if (req.method === "GET" && (path === "/oysterun" || path === "/oysterun/")) {
        const packument = await upstream.json();
        packument.versions[manifest.version] = { ...manifest, _id: `oysterun@${manifest.version}`,
          dist: { tarball: `${server.url}${tarballPath}`, shasum: createHash("sha1").update(bytes).digest("hex"),
            integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}` } };
        packument["dist-tags"] = { ...packument["dist-tags"], [channel]: manifest.version,
          ...(channel === "beta" ? { latest: packument["dist-tags"]?.latest || previousVersion } : {}) };
        packument.time = { ...packument.time, [manifest.version]: new Date().toISOString() };
        const body = Buffer.from(JSON.stringify(packument));
        res.writeHead(200, { "content-type": "application/json", "content-length": body.length });
        return res.end(body);
      }
      const body = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") || "application/octet-stream", "content-length": body.length });
      res.end(body);
    } catch (error) {
      res.writeHead(502); res.end(String(error.message));
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.url = `http://127.0.0.1:${server.address().port}`;
  return server;
}

export async function closeRegistry(registry) {
  const closed = new Promise((resolveClosed, rejectClosed) => {
    registry.close((error) => error ? rejectClosed(error) : resolveClosed());
  });
  registry.closeAllConnections?.();
  await closed;
}

// Test-only candidate whose Host exits right after its startup migrations.
function buildStartFailureTarball(tarball, scratch, env) {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  run("/usr/bin/tar", ["-xzf", tarball, "-C", scratch], { env });
  const server = join(scratch, "package/host-service/server.mjs");
  const text = readFileSync(server, "utf8");
  if (text.split(STARTUP_MIGRATED_MARKER).length !== 2) throw new Error("candidate server.mjs has no unique startup migration marker");
  writeFileSync(server, text.replace(STARTUP_MIGRATED_MARKER, `${STARTUP_MIGRATED_MARKER}
throw new Error("P412 release check: injected target start failure after the startup storage migration");`));
  const output = join(dirname(scratch), `${basename(tarball, ".tgz")}-start-failure.tgz`);
  run("/usr/bin/tar", ["-czf", output, "-C", scratch, "package"], { env });
  return output;
}

function readCallbackSchemaVersion(packageRoot, stackRoot, nodeBin, env) {
  const result = run(nodeBin, ["-e", `const Database = require(require.resolve("better-sqlite3", { paths: [${JSON.stringify(packageRoot)}] }));
const db = new Database(${JSON.stringify(join(stackRoot, "matrix", "homeserver.sqlite"))}, { readonly: true });
process.stdout.write(String(db.prepare("SELECT value FROM matrix_schema_meta WHERE key = 'callback_schema_version'").get()?.value ?? ""));`],
  { env, allowFailure: true });
  return result.status === 0 ? result.stdout : null;
}

function portFree(port, env) {
  const lsof = platform() === "darwin" ? "/usr/sbin/lsof" : "lsof";
  return run(lsof, ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { env, allowFailure: true }).stdout.trim() === "";
}

function findFile(root, name) {
  if (!existsSync(root)) return null;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory()) { const found = findFile(path, name); if (found) return found; }
  }
  return null;
}

async function runScenario(args, name, index, candidate, registry) {
  const dir = join(args.taskRoot, name);
  const stack = `test${args.stackBase + index}`, port = args.basePort + index;
  const prefix = join(dir, "prefix"), stacks = join(dir, "stacks"), hostDir = join(stacks, stack, "host");
  const agents = join(dir, "agents"), agentFolder = join(agents, "main"), fake = join(dir, "fake"), fakeState = join(fake, "state");
  const nodeDir = dirname(args.nodeBin);
  const env = { PATH: `${nodeDir}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: args.home, LANG: "C.UTF-8",
    npm_config_cache: join(args.taskRoot, "npm-cache"), npm_config_update_notifier: "false" };
  const stackEnv = { ...env, OYSTERUN_RELEASE_STACK: stack, OYSTERUN_STACKS_DIR: stacks, OYSTERUN_NODE_BIN: args.nodeBin,
    OYSTERUN_UPDATE_REGISTRY_URL: registry.url, OYSTERUN_CLI_PROFILE_PATH: join(dir, "cli-profiles.json") };
  const report = { scenario: name, stack, port, previous_version: args.previousVersion, candidate_version: candidate.version, checks: {} };
  if (!portFree(port, env)) throw new Error(`port ${port} is not free`);
  assertStackUnused(stack, env, args.home);
  for (const path of [hostDir, agentFolder, fakeState]) mkdirSync(path, { recursive: true });

  run(join(nodeDir, "npm"), ["install", "-g", `oysterun@${args.previousVersion}`, "--prefix", prefix, "--foreground-scripts"], { env, cwd: dir });
  const installed = join(prefix, "lib/node_modules/oysterun");
  for (const provider of ["claude", "codex"]) {
    copyFileSync(join(fixtureDir, `fake-${provider}.mjs`), join(fake, `fake-${provider}.mjs`));
    writeFileSync(join(fake, provider), `#!${args.nodeBin}\nprocess.env.P412_FAKE_PROVIDER_DIR = ${JSON.stringify(fakeState)};\nawait import(${JSON.stringify(join(fake, `fake-${provider}.mjs`))});\n`, { mode: 0o755 });
  }
  const password = `p412-${createHash("sha256").update(`${dir}${Date.now()}${Math.random()}`).digest("hex").slice(0, 24)}`;
  const hashed = run(args.nodeBin, ["--input-type=module", "-e",
    `const m = await import(${JSON.stringify(join(installed, "host-service/dashboard-password.mjs"))}); process.stdout.write(m.hashDashboardPassword(process.argv[1]));`, password], { env });
  writeFileSync(join(hostDir, "config.json"), `${JSON.stringify({ connection_mode: "direct", port, dashboard_user: "admin",
    dashboard_password_hash: hashed.stdout, claude_command: join(fake, "claude"), codex_command: join(fake, "codex"),
    provider_command_intent: { claude: "manual", codex: "manual" }, default_browse_path: agents }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(hostDir, "config.dev.json"), `${JSON.stringify({ dashboard_user: "admin", dashboard_password: password })}\n`, { mode: 0o600 });
  // Beta releases are selectable only with the Host Preferences beta control.
  if (args.channel === "beta") writeFileSync(join(hostDir, "config.debug.json"), `${JSON.stringify({ debug_host_preferences_beta_update_enabled: true })}\n`, { mode: 0o600 });

  const oysterun = (argv, options = {}) => run(join(prefix, "bin/oysterun"), argv, { env: stackEnv, cwd: dir, ...options });
  // Since P702 a loopback login needs this Host's listener binding, read from the CLI's selected config dir; the
  // stack's HOME is not the invoking user's, so name the stack's Host folder for product CLI calls.
  const cli = (argv) => {
    const result = oysterun([...argv, "--json"], { allowFailure: true, env: { ...stackEnv, OYSTERUN_CONFIG_DIR: hostDir } });
    const parsed = JSON.parse(result.stdout || "{}");
    if (parsed.ok !== true) throw new Error(`oysterun ${argv.slice(0, 2).join(" ")}: ${parsed.error?.message || result.stderr}`);
    return parsed.result;
  };
  const health = async () => { const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) }); return response.ok ? response.json() : null; };
  const operation = () => { const path = findFile(hostDir, "update-operation-state.json"); return path ? JSON.parse(readFileSync(path, "utf8")) : null; };
  try {
    oysterun(["service:install"]);
    const previousHealth = await waitFor("previous Host health", async () => {
      const body = await health();
      return body?.status === "ok" ? body : null;
    }, 120_000);
    report.checks.previous_listener_binding = await waitForPreviousListenerBinding(hostDir, previousHealth);
    cli(["auth", "login", "--host", `http://127.0.0.1:${port}`, "--password", password]);
    const start = (provider, sessionName, extra) => cli(["sessions", "start", "--agent-id", "main", "--agent-folder", agentFolder,
      "--provider", provider, "--session-name", sessionName, "--clear-tags", ...extra]).session_id;
    const codex = ["--model", "gpt-p412", "--approval-policy", "never", "--sandbox-mode", "workspace-write"];
    const source = await startSessionAfterModelRefresh("fake Codex source model refresh", () => start("codex", "p412-source", codex));
    const target = await startSessionAfterModelRefresh("fake Codex target model refresh", () => start("codex", "p412-target", codex));
    const claude = await startSessionAfterModelRefresh("fake Claude model refresh", () =>
      start("claude", "p412-never-messaged-claude", ["--model", "default", "--permission-mode", "bypassPermissions"]));
    const recent = (id) => cli(["chat", "recent", "--session-id", id, "--limit", "20"]).messages || [];
    cli(["chat", "send", "--session-id", target, "--text", "P412 history", "--no-callback"]);
    await waitFor("target reply", () => recent(target).some((row) => /DONE/.test(row.body || row.text || "")), 120_000);
    cli(["chat", "send", "--session-id", source, "--text", `P412_CALLBACK_TO:${target}`, "--no-callback"]);
    await waitFor("delivered callback", () => cli(["chat", "callback", "list", "--session-id", source]).records
      ?.some((row) => row.callback_state === "delivered"), 180_000);
    const loop = cli(["chat", "loop", "create", "--session-id", claude, "--interval", "1h", "--text", "P412 loop", "--enabled", "true"]);
    cli(["chat", "loop", "disable", "--session-id", claude, "--loop-id", loop.schedule?.id || loop.loop?.id || loop.loop_id]);
    const claudeRoom = recent(claude);
    report.checks.claude_room_has_only_host_notices = claudeRoom.length >= 2 && claudeRoom.every((row) => row.role !== "user");
    const before = cli(["sessions", "list"]).sessions.map((row) => row.sessionId || row.session_id);
    report.checks.sessions_before = before.length;

    if (name === "forced_session_failure") writeFileSync(join(fakeState, "fail-resume"), "1");
    const previousPid = (await health())?.pid ?? null;
    // The terminal entry point follows the Host-scheduled operation; observe
    // the durable operation state while it runs.
    const updateCommand = spawn(join(prefix, "bin/oysterun"), ["service:update", "--channel", args.channel],
      { env: stackEnv, cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let updateOutput = "";
    updateCommand.stdout.on("data", (chunk) => { updateOutput = (updateOutput + chunk).slice(-4000); });
    updateCommand.stderr.on("data", (chunk) => { updateOutput = (updateOutput + chunk).slice(-4000); });
    const updateExit = new Promise((done) => updateCommand.once("exit", (code) => done(code)));
    await waitFor("update operation start", () => operation(), 300_000, 2000);
    const terminal = await waitFor("terminal update operation", async () => {
      const state = operation();
      if (!state || state.running || ["restart_scheduled", "restart_runner_started", "post_restart_health_failed"].includes(state.status)) return null;
      await sleep(10_000);
      const again = operation();
      return again?.status === state.status && !again.running ? again : null;
    }, args.updateTimeoutMs, 3000);
    rmSync(join(fakeState, "fail-resume"), { force: true });
    report.checks.update_command_exit = await Promise.race([updateExit, sleep(120_000).then(() => "still_running")]);
    if (report.checks.update_command_exit === "still_running") updateCommand.kill();
    report.update_command_tail = updateOutput.replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]").slice(-1200);
    report.operation = { status: terminal.status, terminal_result_status: terminal.terminal_result_status,
      final_observed_version: terminal.final_observed_version, next_safe_action: terminal.next_safe_action,
      root_failure: terminal.root_failure ? { stage: terminal.root_failure.stage, check: terminal.root_failure.check } : null,
      continuity_state: terminal.continuity_state };
    // No crash loop: one healthy Host process that stays the same.
    const first = await health().catch(() => null);
    await sleep(30_000);
    const second = await health().catch(() => null);
    report.checks.host_stable = Boolean(first?.status === "ok" && second?.status === "ok" &&
      (first.pid === undefined || first.pid === second.pid));
    report.checks.running_version = readJsonVersion(join(prefix, "lib/node_modules/oysterun/package.json"));
    report.checks.previous_host_pid_changed = previousPid === null || second?.pid !== previousPid;
    // An update restart ends dashboard logins; sign in again like a user.
    try { cli(["auth", "login", "--host", `http://127.0.0.1:${port}`, "--password", password]); report.checks.login_after_update = "ok"; }
    catch (error) { report.checks.login_after_update = error.message.slice(0, 300); }
    let sessionStart = null;
    try {
      const probe = start("codex", "p412-after-update", codex);
      cli(["sessions", "stop", "--session-id", probe, "--confirm"]);
      sessionStart = "ok";
    } catch (error) { sessionStart = error.message.slice(0, 300); }
    report.checks.session_start_stop_after_update = sessionStart;
    const after = (() => { try { return cli(["sessions", "list"]).sessions.map((row) => row.sessionId || row.session_id); } catch { return []; } })();
    report.checks.pre_update_sessions_present = before.every((id) => after.includes(id));
    report.checks.callback_schema_version_after = readCallbackSchemaVersion(join(prefix, "lib/node_modules/oysterun"),
      join(stacks, stack), args.nodeBin, env);
    if (terminal.continuity_path && existsSync(terminal.continuity_path)) {
      const receipt = JSON.parse(readFileSync(terminal.continuity_path, "utf8"));
      report.checks.continuity_state = receipt.state;
      report.checks.schema_recovery = receipt.schema_recovery?.applied || null;
    }

    const unblocked = sessionStart === "ok" && report.checks.host_stable;
    if (name === "normal") {
      report.passed = unblocked && terminal.status === "update_complete" && !terminal.root_failure &&
        report.checks.running_version === candidate.version && report.checks.pre_update_sessions_present;
    } else if (name === "target_start_failure") {
      report.outcome = terminal.status === "rolled_back" ? "previous_version_on_upgraded_data" : "not_rolled_back";
      report.passed = unblocked && terminal.status === "rolled_back" &&
        report.checks.running_version === args.previousVersion && report.checks.pre_update_sessions_present &&
        report.checks.continuity_state === "ROLLED_BACK_HEALTHY";
    } else {
      const kept = terminal.status === "update_complete" && report.checks.running_version === candidate.version && Boolean(terminal.root_failure);
      const restored = terminal.status === "rolled_back" && report.checks.running_version === args.previousVersion;
      report.outcome = kept ? "target_kept_with_recorded_failure" : restored ? "previous_version_on_upgraded_data" : "neither";
      report.passed = unblocked && (kept || restored);
    }
  } catch (error) {
    report.passed = false;
    report.error = error.message.slice(0, 2000);
  } finally {
    run(join(prefix, "bin/oysterun"), ["service:stop"], { env: stackEnv, cwd: dir, allowFailure: true, timeout: 120_000 });
    if (platform() === "darwin") run(join(prefix, "bin/oysterun"), ["service:uninstall"], { env: stackEnv, cwd: dir, allowFailure: true, timeout: 120_000 });
    report.checks.port_released_after_cleanup = portFree(port, env);
  }
  return report;
}


function readJsonVersion(path) {
  try { return JSON.parse(readFileSync(path, "utf8")).version; } catch { return null; }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.taskRoot, { recursive: true });
  const candidate = readTarballManifest(resolve(args.candidateTarball), join(args.taskRoot, "candidate-manifest"),
    { PATH: "/usr/bin:/bin" });
  const reports = [];
  for (const [index, name] of args.scenarios.entries()) {
    const tarball = name === "target_start_failure"
      ? buildStartFailureTarball(resolve(args.candidateTarball), join(args.taskRoot, "start-failure-package"), { PATH: "/usr/bin:/bin" })
      : resolve(args.candidateTarball);
    const registry = await startRegistry({ tarball, manifest: candidate, previousVersion: args.previousVersion, channel: args.channel });
    try {
      const report = await runScenario(args, name, index, candidate, registry);
      reports.push(report);
      console.log(JSON.stringify(report));
    } finally {
      await closeRegistry(registry);
    }
  }
  const summary = { schema: "oysterun.previous_release_update_check.v1", previous_version: args.previousVersion,
    candidate_version: candidate.version, passed: reports.every((row) => row.passed), reports };
  writeFileSync(args.report || join(args.taskRoot, "previous-release-update-report.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`previous release update check: ${summary.passed ? "PASS" : "FAIL"}`);
  if (!summary.passed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`[p412-release-check] ${error.message}`); process.exitCode = 1; });
}
