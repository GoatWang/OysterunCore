// P650 (Owner 2026-11-23 "全部這一輪"): Session Setup offered an OpenCode effort, OpenCode reported it as not applied,
// and Start Session failed with only "Oysterun Host request failed.". A real Host process against the fake
// `opencode acp`: such a start now succeeds on the model default, and an OpenCode start error that names its cause
// reaches Session Setup with that cause instead of the generic Host error.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dashboardPassword = "p650-test-password";

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitFor(label, fn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function requestJson(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

// One Host per fake OpenCode scenario.
async function withHost(scenario, run) {
  const testRoot = mkdtempSync(join(tmpdir(), `oysterun-p650-${scenario}-`));
  const configDir = join(testRoot, "config");
  const browseRoot = join(testRoot, "agents");
  const agentFolder = join(browseRoot, "p650-agent");
  const binDir = join(testRoot, "bin");
  mkdirSync(agentFolder, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const fakeOpencode = join(binDir, "opencode");
  writeFileSync(fakeOpencode, `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "p486-fake-opencode.mjs")}" "$@"\n`);
  chmodSync(fakeOpencode, 0o755);
  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig } = await import(`./config.mjs?p650=${scenario}`);
  const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p650=${scenario}`);
  const { writeProviderModelParams } = await import("./provider-model-params.mjs");
  writeProviderModelParams({ provider_models: { opencode: { models: [{
    id: "openai/gpt-6-sol", reasoningEffortOptions: ["low", "medium", "high"], defaultReasoningEffort: "medium",
  }] } } }, { configDir });
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(dashboardPassword),
    default_browse_path: browseRoot,
    device_id: "p650-boundary-host",
    device_token: ["p650", "boundary", "credential"].join("-"),
    cloud_registration_state: "registered",
  });
  if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logs = [];
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) {
    if (key.startsWith("OYSTERUN_")) delete childEnv[key];
  }
  Object.assign(childEnv, {
    PATH: `${binDir}:${process.env.PATH || ""}`,
    HOME: testRoot,
    CODEX_HOME: join(testRoot, ".codex"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: join(__dirname, ".."),
    FAKE_OPENCODE_STATE: join(testRoot, "fake-opencode-state.json"),
    FAKE_OPENCODE_SCENARIO: scenario,
  });
  const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  try {
    await waitFor(`P650 ${scenario} Host health`, async () => (await fetch(`${baseUrl}/health`)).ok);
    const login = await requestJson(baseUrl, "/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const start = (extra = {}) => requestJson(baseUrl, "/session/start", {
      method: "POST",
      token: login.body.token,
      body: { agent_id: "p650-agent", agent_folder: agentFolder, session_name: `P650 ${scenario}`, provider: "opencode",
        model: "openai/gpt-6-sol", reasoning_effort: "low", ...extra },
    });
    await run({ start, baseUrl, token: login.body.token });
  } catch (error) {
    console.error(logs.join("").slice(-6000));
    throw error;
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 5_000);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
    });
    rmSync(testRoot, { recursive: true, force: true });
  }
}

// Setup offered "low"; OpenCode reports the model default instead: the Session starts on that default.
await withHost("effort-not-applied", async ({ start, baseUrl, token }) => {
  const started = await start();
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const sessionId = started.body.session_id;
  const send = await requestJson(baseUrl, "/session/send", { method: "POST", token, body: { session_id: sessionId, text: "hi", nickname: "Owner" } });
  assert.equal(send.status, 200, JSON.stringify(send.body));
  const page = await waitFor("the default-effort note", async () => {
    const result = await requestJson(baseUrl, `/session/messages?session_id=${encodeURIComponent(sessionId)}&limit=50`, { token });
    return (result.body.messages || []).some((message) => /OpenCode did not apply effort low/.test(message.text || "")) ? result.body : null;
  });
  const note = page.messages.find((message) => /OpenCode did not apply effort low/.test(message.text || ""));
  assert.match(note.text, /this Session uses the model's default \(medium\)\. Choose another effort to change it\./);
});

// An OpenCode start error that names its cause reaches Session Setup with it.
await withHost("no-session-id", async ({ start }) => {
  const failed = await start();
  assert.equal(failed.status, 503, JSON.stringify(failed.body));
  // The ACP response check names the broken session/new answer.
  assert.match(failed.body.code, /^opencode_acp_/);
  assert.equal(failed.body.provider, "opencode");
  assert.ok(failed.body.error && failed.body.error !== "Oysterun Host request failed.", JSON.stringify(failed.body));
  console.log("named start error:", failed.body.code, "|", failed.body.error.slice(0, 160));
});
console.log("P650 OpenCode start HTTP PASS: unapplied effort starts on the model default; a named start error keeps its cause");
