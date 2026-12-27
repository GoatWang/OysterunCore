// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const binPath = join(repoRoot, "bin/oysterun.mjs");
const root = mkdtempSync(join(tmpdir(), "p890-http-"));
const config = join(root, "host");
const agents = join(root, "agents");
const binDir = join(root, "bin");
mkdirSync(agents);
mkdirSync(binDir);

const capturedParentEnvPath = join(root, "parent-env.json");
const capturedSchedResultPath = join(root, "sched-cli-result.json");

function writeExecutable(name, body) {
  const path = join(binDir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}`);
  chmodSync(path, 0o755);
  return path;
}

// Fake Codex executable supporting both interactive app-server (live parent Session)
// and direct `codex exec` (Host Scheduler run), exporting Host-injected OYSTERUN_* env
// so the test invokes the real CLI under genuine Host-issued live_session & scheduler_run tokens.
const fakeCodex = writeExecutable(
  "codex",
  `
const { spawnSync } = require("child_process");
const { writeFileSync } = require("fs");
const captureEnv = () => Object.fromEntries(
  Object.entries(process.env).filter(([k]) => k.startsWith("OYSTERUN_"))
);
if (process.argv[2] === "exec") {
  const runCli = (args) => {
    const r = spawnSync(process.execPath, [${JSON.stringify(binPath)}, ...args, "--json"], {
      env: process.env,
      encoding: "utf8",
    });
    const text = (r.stdout || r.stderr || "").trim();
    return {
      code: r.status,
      json: text.startsWith("{") ? JSON.parse(text) : null,
      stderr: r.stderr,
    };
  };
  const omitted = runCli([
    "sessions", "start", "--agent-id", "project-a", "--provider", "debug-fixture",
    "--model", "0.5s", "--session-name", "Should Fail Inside Sched",
  ]);
  const tagged = runCli([
    "sessions", "start", "--agent-id", "project-a", "--provider", "debug-fixture",
    "--model", "0.5s", "--session-name", "Sched Tagged", "--tags", "provider-compat",
  ]);
  const cleared = runCli([
    "sessions", "start", "--agent-id", "project-a", "--provider", "debug-fixture",
    "--model", "0.5s", "--session-name", "Sched Untagged", "--clear-tags",
  ]);
  writeFileSync(${JSON.stringify(capturedSchedResultPath)}, JSON.stringify({
    env: captureEnv(),
    omitted,
    tagged,
    cleared,
  }));
  process.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "P890_SCHED_OK" } }) + "\\n");
  process.exit(0);
}
if (process.argv[2] !== "app-server") {
  process.stdout.write("codex-cli 0.175.0\\n");
  process.exit(0);
}
writeFileSync(${JSON.stringify(capturedParentEnvPath)}, JSON.stringify(captureEnv()));
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
let buffer = "";
let threadSeq = 0;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (!msg.method || !Object.prototype.hasOwnProperty.call(msg, "id")) continue;
    if (msg.method === "thread/start") return respond(msg.id, { thread: { id: "p890-thread-" + (++threadSeq) } });
    if (msg.method === "thread/resume") return respond(msg.id, { thread: { id: msg.params.threadId }, initialTurnsPage: { data: [] } });
    if (msg.method === "model/list") return respond(msg.id, { data: [] });
    respond(msg.id, {});
  }
});
process.stdin.on("end", () => process.exit(0));
`
);

process.env.OYSTERUN_CONFIG_DIR = config;
const { writeConfig } = await import("./config.mjs");
const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const { writeProviderModelParams } = await import("./provider-model-params.mjs");

writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword("p890-fixture"),
  default_browse_path: agents,
  debug_fixture_provider_enabled: true,
  codex_command: fakeCodex,
  device_id: "p890-boundary",
  device_token: "p890-boundary-credential",
  cloud_registration_state: "registered",
});
writeProviderModelParams(
  {
    provider_models: {
      codex: {
        models: [
          {
            id: "p890-codex",
            reasoningEffortOptions: ["low", "medium", "high"],
            defaultReasoningEffort: "low",
            isDefault: true,
          },
        ],
      },
    },
  },
  { configDir: config }
);

const port = await new Promise((resolve) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const origin = `http://127.0.0.1:${port}`;
const hostEnv = {
  ...process.env,
  OYSTERUN_CONFIG_DIR: config,
  OYSTERUN_PORT: String(port),
  OYSTERUN_DEFAULT_BROWSE_PATH: agents,
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(config, "matrix/homeserver.db"),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(config, "matrix/media"),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: repoRoot,
};

let logs = "";
const host = spawn(process.execPath, ["server.mjs"], {
  cwd: here,
  env: hostEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
host.stdout.on("data", (b) => { logs += b; });
host.stderr.on("data", (b) => { logs += b; });

async function wait(label, fn, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {}
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${label}\n${logs.slice(-4000)}`);
}

let dashboardToken = "";
async function api(path, { method = "GET", body, authToken = dashboardToken, extraHeaders = {} } = {}) {
  const res = await fetch(origin + path, {
    method,
    headers: {
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

function runCliRaw(args, { customEnv = null, useDashboardFlags = true } = {}) {
  return new Promise((resolve, reject) => {
    const fullArgs = [
      binPath,
      ...args,
      ...(useDashboardFlags ? ["--host", origin, "--token", dashboardToken] : []),
      "--json",
    ];
    const child = spawn(process.execPath, fullArgs, {
      env: customEnv || hostEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (b) => { out += b; });
    child.stderr.on("data", (b) => { err += b; });
    child.on("error", reject);
    child.on("exit", (code) => {
      resolve({
        code,
        stdout: out,
        stderr: err,
        json: out.trim().startsWith("{")
          ? JSON.parse(out)
          : err.trim().startsWith("{")
            ? JSON.parse(err)
            : null,
      });
    });
  });
}

await test("P890 real isolated Host E2E: standalone terminal, live parent Session, scheduler run, consecutive starts, literals, direct HTTP & resume compatibility", async () => {
  try {
    await wait("Host /health", async () => (await fetch(`${origin}/health`)).ok);
    const login = await api("/auth/login", {
      method: "POST",
      body: { username: "admin", password: "p890-fixture" },
      authToken: "",
    });
    assert.equal(login.status, 200);
    dashboardToken = login.data.token;

    const projectA = join(agents, "Project A");
    const projectUntouched = join(agents, "Project Untouched");
    mkdirSync(projectA);
    mkdirSync(projectUntouched);

    // 1. Standalone terminal CLI: omitted --tags fails exit 2 with ZERO side effects
    const omittedTerm = await runCliRaw([
      "sessions",
      "start",
      "--agent-id",
      "project-untouched",
      "--provider",
      "debug-fixture",
      "--model",
      "0.5s",
      "--session-name",
      "Should Not Start",
    ]);
    assert.equal(omittedTerm.code, 2);
    assert.equal(omittedTerm.json.ok, false);
    assert.match(omittedTerm.json.error.message, /--tags.*--clear-tags/);
    assert.equal(existsSync(join(projectUntouched, ".oysterun")), false, "failed start must not initialize .oysterun");
    assert.equal((await api("/sessions")).data.sessions.length, 0, "failed start must create 0 Sessions");

    // 2. Standalone terminal CLI: ordered --tags, consecutive starts, --clear-tags, literal --tags none
    const s1 = await runCliRaw([
      "sessions",
      "start",
      "--agent-id",
      "project-a",
      "--provider",
      "debug-fixture",
      "--model",
      "0.5s",
      "--session-name",
      "Admin Design",
      "--tags",
      "admin-site,review",
    ]);
    assert.equal(s1.code, 0, s1.stderr);
    const sid1 = s1.json.result.session_id;
    const status1 = await runCliRaw(["sessions", "status", "--session-id", sid1]);
    const prof1 = await runCliRaw(["sessions", "profile", "get", "--session-id", sid1]);
    assert.equal(status1.code, 0);
    assert.equal(prof1.code, 0);
    assert.equal(prof1.json.result.session_name, "Admin Design");
    assert.deepEqual(prof1.json.result.tags, ["admin-site", "review"]);

    // Consecutive start with --clear-tags must NOT inherit previous start's tags
    const s2 = await runCliRaw([
      "sessions",
      "start",
      "--agent-id",
      "project-a",
      "--provider",
      "debug-fixture",
      "--model",
      "0.5s",
      "--session-name",
      "Scratch Untagged",
      "--clear-tags",
    ]);
    assert.equal(s2.code, 0, s2.stderr);
    const prof2 = await runCliRaw(["sessions", "profile", "get", "--session-id", s2.json.result.session_id]);
    assert.deepEqual(prof2.json.result.tags, []);

    // Literal --tags none creates ["none"]
    const s3 = await runCliRaw([
      "sessions",
      "start",
      "--agent-id",
      "project-a",
      "--provider",
      "debug-fixture",
      "--model",
      "0.5s",
      "--session-name",
      "Literal None",
      "--tags",
      "none",
    ]);
    assert.equal(s3.code, 0, s3.stderr);
    const prof3 = await runCliRaw(["sessions", "profile", "get", "--session-id", s3.json.result.session_id]);
    assert.deepEqual(prof3.json.result.tags, ["none"]);

    // Resume & profile update without --tags preserve existing tags
    const upd1 = await runCliRaw([
      "sessions",
      "profile",
      "update",
      "--session-id",
      sid1,
      "--session-name",
      "Admin Design v2",
    ]);
    assert.equal(upd1.code, 0, upd1.stderr);
    const prof1AfterUpd = await runCliRaw(["sessions", "profile", "get", "--session-id", sid1]);
    assert.equal(prof1AfterUpd.json.result.session_name, "Admin Design v2");
    assert.deepEqual(prof1AfterUpd.json.result.tags, ["admin-site", "review"]);

    assert.equal((await runCliRaw(["sessions", "stop", "--session-id", sid1, "--confirm"])).code, 0);
    const resumed1 = await runCliRaw(["sessions", "resume", "--session-id", sid1]);
    assert.equal(resumed1.code, 0, resumed1.stderr);
    const prof1AfterResume = await runCliRaw(["sessions", "profile", "get", "--session-id", sid1]);
    assert.deepEqual(prof1AfterResume.json.result.tags, ["admin-site", "review"]);

    // 3. Real Host-injected live parent Session environment ("Parent Coordinator")
    const parentStart = await runCliRaw([
      "sessions",
      "start",
      "--agent-id",
      "project-a",
      "--provider",
      "codex",
      "--model",
      "p890-codex",
      "--reasoning-effort",
      "low",
      "--approval-policy",
      "never",
      "--session-name",
      "Parent Coordinator",
      "--tags",
      "coord",
    ]);
    assert.equal(parentStart.code, 0, parentStart.stderr);
    const parentEnv = await wait("captured parent env", () =>
      existsSync(capturedParentEnvPath) ? JSON.parse(readFileSync(capturedParentEnvPath, "utf8")) : null
    );
    assert.ok(parentEnv.OYSTERUN_CAPABILITY_TOKEN, "Host must inject live_session capability token");
    const liveCliEnv = { ...process.env, ...parentEnv };

    // Inside live parent Session: omitted --tags MUST fail exit 2 (never inherits "Parent Coordinator")
    const beforeCountLive = (await api("/sessions")).data.sessions.length;
    const omittedLive = await runCliRaw(
      [
        "sessions",
        "start",
        "--agent-id",
        "project-a",
        "--provider",
        "debug-fixture",
        "--model",
        "0.5s",
        "--session-name",
        "Should Fail Inside Parent",
      ],
      { customEnv: liveCliEnv, useDashboardFlags: false }
    );
    assert.equal(omittedLive.code, 2);
    assert.equal((await api("/sessions")).data.sessions.length, beforeCountLive, "failed live start creates 0 Sessions");

    // Inside live parent Session: explicit --tags 'bug-report' creates ["bug-report"] (not parent name)
    const childTagged = await runCliRaw(
      [
        "sessions",
        "start",
        "--agent-id",
        "project-a",
        "--provider",
        "debug-fixture",
        "--model",
        "0.5s",
        "--session-name",
        "Bug Triage",
        "--tags",
        "bug-report",
      ],
      { customEnv: liveCliEnv, useDashboardFlags: false }
    );
    assert.equal(childTagged.code, 0, childTagged.stderr);
    const childTaggedProf = await runCliRaw(["sessions", "profile", "get", "--session-id", childTagged.json.result.session_id]);
    assert.deepEqual(childTaggedProf.json.result.tags, ["bug-report"]);

    // Inside live parent Session: explicit --clear-tags creates [] (NOT ["Parent Coordinator"])
    const childUntagged = await runCliRaw(
      [
        "sessions",
        "start",
        "--agent-id",
        "project-a",
        "--provider",
        "debug-fixture",
        "--model",
        "0.5s",
        "--session-name",
        "Child Untagged",
        "--clear-tags",
      ],
      { customEnv: liveCliEnv, useDashboardFlags: false }
    );
    assert.equal(childUntagged.code, 0, childUntagged.stderr);
    const childUntaggedProf = await runCliRaw(["sessions", "profile", "get", "--session-id", childUntagged.json.result.session_id]);
    assert.deepEqual(childUntaggedProf.json.result.tags, []);

    // Direct HTTP POST /session/start backward-compatibility control (omitted tags with live_session token)
    const directLive = await api("/session/start", {
      method: "POST",
      authToken: parentEnv.OYSTERUN_CAPABILITY_TOKEN,
      extraHeaders: { "X-Oysterun-Capability-Auth": "runtime" },
      body: {
        agent_id: "project-a",
        provider: "debug-fixture",
        model: "0.5s",
        session_name: "Direct HTTP Legacy Control",
        install_oysterun_skills: false,
      },
    });
    assert.equal(directLive.status, 200);
    const directLiveProf = await runCliRaw(["sessions", "profile", "get", "--session-id", directLive.data.session_id]);
    assert.deepEqual(
      directLiveProf.json.result.tags,
      ["Parent Coordinator"],
      "direct HTTP POST /session/start preserves legacy behavior untouched"
    );

    // 4. Real Host-injected Scheduler run environment (OYSTERUN_SCHEDULE_RUN_ID + capability token)
    const createdSched = await runCliRaw([
      "scheduler",
      "create",
      "--session-id",
      parentStart.json.result.session_id,
      "--title",
      "P890 Sched Env Probe",
      "--prompt",
      "capture scheduler env",
      "--frequency",
      "daily",
      "--time",
      "23:55",
      "--enabled",
      "false",
    ]);
    assert.equal(createdSched.code, 0, createdSched.stderr);
    const scheduleId = createdSched.json.result.schedule.id;
    const testRun = await runCliRaw(["scheduler", "test-run", "--schedule-id", scheduleId]);
    assert.equal(testRun.code, 0, testRun.stderr);
    const schedRes = await wait("captured scheduler CLI results", () =>
      existsSync(capturedSchedResultPath) ? JSON.parse(readFileSync(capturedSchedResultPath, "utf8")) : null
    );
    assert.ok(schedRes.env.OYSTERUN_SCHEDULE_RUN_ID, "Host must inject OYSTERUN_SCHEDULE_RUN_ID");
    assert.ok(schedRes.env.OYSTERUN_CAPABILITY_TOKEN, "Host must inject scheduler capability token");
    assert.equal(schedRes.omitted.code, 2, "omitted --tags inside Scheduler run must fail exit 2");
    assert.equal(schedRes.tagged.code, 0, schedRes.tagged.stderr);
    const schedTaggedProf = await runCliRaw([
      "sessions",
      "profile",
      "get",
      "--session-id",
      schedRes.tagged.json.result.session_id,
    ]);
    assert.deepEqual(schedTaggedProf.json.result.tags, ["provider-compat"]);
    assert.equal(schedRes.cleared.code, 0, schedRes.cleared.stderr);
    const schedClearedProf = await runCliRaw([
      "sessions",
      "profile",
      "get",
      "--session-id",
      schedRes.cleared.json.result.session_id,
    ]);
    assert.deepEqual(schedClearedProf.json.result.tags, []);

    // Cleanly stop all created Sessions
    const liveAll = (await api("/sessions")).data.sessions;
    for (const s of liveAll) {
      await runCliRaw(["sessions", "stop", "--session-id", s.sessionId || s.session_id, "--confirm"]);
    }
    console.log("P890 isolated real-Host E2E passed (terminal + live parent + scheduler + direct HTTP + resume).");
  } catch (error) {
    console.error(logs.slice(-10_000));
    throw error;
  } finally {
    const exit = new Promise((r) => host.once("exit", r));
    host.kill("SIGTERM");
    if (host.exitCode === null) await exit;
    rmSync(root, { recursive: true, force: true });
  }
});
