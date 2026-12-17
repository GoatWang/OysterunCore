// P645 (Owner 2026-11-23): OpenCode runs without subagents inside Oysterun, so
// the P486 "Run subagents in the background" setting is retired. An old saved
// value (folder `.oysterun/config.json`, Host Preferences) is obsolete
// read-only data: never applied, never reported, never rewritten. Every Host
// path that carried it (start, status, running and History rows, History
// Resume, Host Preferences) is checked here; the launched `opencode acp`
// always gets the task tool denied and no background variable.
// No Host restart runs here (phase_execution.md item 3a).
// Default model (Owner A, 2026-11-13), the Host's resolution read by Session
// Setup: OpenCode's own configured default, else the folder's or the Host's
// saved model, else no model (never the first listed one).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p486-bg-paths-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const folderOn = join(browseRoot, "p486-folder-on");
const folderPlain = join(browseRoot, "p486-folder-plain");
const folderModel = join(browseRoot, "p486-folder-model");
const binDir = join(testRoot, "bin");
const dashboardPassword = "p486-test-password";
for (const dir of [join(folderOn, ".oysterun"), join(folderModel, ".oysterun"), folderPlain, binDir]) mkdirSync(dir, { recursive: true });
// The folder's own saved value is ON (an old saved value, now obsolete).
const folderOnConfig = `${JSON.stringify({ interface: { background_subagents: true } }, null, 2)}\n`;
writeFileSync(join(folderOn, ".oysterun", "config.json"), folderOnConfig);
// A folder with its own saved OpenCode model.
writeFileSync(join(folderModel, ".oysterun", "config.json"), `${JSON.stringify({ interface: { provider: "opencode", model: "openai/gpt-6-sol" } }, null, 2)}\n`);
const fakeOpencode = join(binDir, "opencode");
writeFileSync(fakeOpencode, `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "p486-fake-opencode.mjs")}" "$@"\n`);
chmodSync(fakeOpencode, 0o755);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p486bg=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p486bg=${Date.now()}`);
const { writeProviderModelParams } = await import("./provider-model-params.mjs");
// isDefault marks OpenCode's own configured default model (none at first).
const writeOpencodeModels = (configuredDefault, ids = ["openai/gpt-5.3-codex-spark", "openai/gpt-6-luna", "openai/gpt-6-sol"]) =>
  writeProviderModelParams({ provider_models: { opencode: { models: ids.map((id) => ({
    id, reasoningEffortOptions: ["none", "high"], defaultReasoningEffort: "none", isDefault: id === configuredDefault,
  })) } } }, { configDir });
writeOpencodeModels(null);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p486-bg-paths-host",
  device_token: ["p486", "bg", "paths", "credential"].join("-"),
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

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

const port = await reservePort();
assert.notEqual(port, 8802);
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
  FAKE_OPENCODE_LOG: join(testRoot, "fake-opencode.log"),
});
const launchEnvs = () => readFileSync(join(testRoot, "fake-opencode.log"), "utf8").split("\n").filter(Boolean)
  .map((line) => JSON.parse(line)).filter((entry) => entry.env).map((entry) => entry.env);

async function startHost(label) {
  const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitFor(`${label} health`, async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await requestJson(baseUrl, "/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return { child, baseUrl, token: login.body.token };
}

async function stopHost(host) {
  if (host.child.exitCode !== null || host.child.signalCode !== null) return;
  const exited = new Promise((resolve) => host.child.once("exit", resolve));
  host.child.kill("SIGTERM");
  const timer = setTimeout(() => host.child.kill("SIGKILL"), 15_000);
  await exited;
  clearTimeout(timer);
}

let host = null;
try {
  host = await startHost("task Host");
  const get = (path) => requestJson(host.baseUrl, path, { token: host.token });
  const post = (path, body) => requestJson(host.baseUrl, path, { method: "POST", token: host.token, body });
  async function startSession(agentId, folder, extra = {}) {
    const start = await post("/session/start", {
      agent_id: agentId, agent_folder: folder, session_name: `P486 ${agentId}`, provider: "opencode",
      model: "openai/gpt-6-luna", reasoning_effort: "high", ...extra,
    });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    return start.body.session_id;
  }
  const status = async (sessionId) => {
    const read = await get(`/session/status?session_id=${encodeURIComponent(sessionId)}`);
    assert.equal(read.status, 200, JSON.stringify(read.body));
    return read.body;
  };
  const collectionRow = (sessionId, kind) =>
    waitFor(`${kind} collection row ${sessionId}`, async () => {
      const read = await get("/sessions/collection?view=all");
      return (read.body.rows || []).find((row) => row.session_id === sessionId && row.kind === kind) || null;
    });

  // An old client still sending the field, a folder saved ON, and a plain folder: the same OpenCode launch.
  const own = await startSession("p645-own-on", folderPlain, { background_subagents: true });
  const fromFolder = await startSession("p645-from-folder", folderOn);
  const plain = await startSession("p645-plain", folderPlain);
  for (const sessionId of [own, fromFolder, plain]) {
    assert.equal("background_subagents" in (await status(sessionId)), false, "status reports no Background subagents value");
    assert.equal("background_subagents" in (await collectionRow(sessionId, "running")), false, "running row: no value");
  }
  for (const env of launchEnvs()) {
    assert.equal(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, null, "never the background variable");
    assert.equal(env.OPENCODE_PERMISSION, null, "never OPENCODE_PERMISSION");
    assert.equal(JSON.parse(env.OPENCODE_CONFIG_CONTENT).permission.task, "deny", "the task (subagent) tool is denied");
  }
  assert.ok(launchEnvs().length >= 3, "each Session launched opencode acp");
  assert.equal(readFileSync(join(folderOn, ".oysterun", "config.json"), "utf8"), folderOnConfig, "the folder's old value is not rewritten");

  // Stop and History Resume: the History row carries no value and the resumed Session launches the same way.
  const stop = await post("/session/stop", { session_id: own });
  assert.equal(stop.status, 200, JSON.stringify(stop.body));
  const historyRow = await collectionRow(own, "history");
  assert.equal("background_subagents" in historyRow, false, "History row: no value");
  const launchesBefore = launchEnvs().length;
  const resume = await post("/session/resume", {
    session_id: own, source_session_id: own, agent_id: historyRow.agent_id, agent_folder: historyRow.agent_folder,
    session_name: historyRow.session_name, provider: historyRow.runtime, model: historyRow.model, background_subagents: true,
  });
  assert.equal(resume.status, 200, JSON.stringify(resume.body));
  await waitFor("resumed Session", async () => (await get(`/session/status?session_id=${encodeURIComponent(own)}`)).status === 200);
  await waitFor("resumed launch", async () => launchEnvs().length > launchesBefore);
  const resumedEnv = launchEnvs().at(-1);
  assert.equal(resumedEnv.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, null);
  assert.equal(JSON.parse(resumedEnv.OPENCODE_CONFIG_CONTENT).permission.task, "deny");

  // Default model: the Host's resolution that Session Setup reads for a folder (/dev/folder-config).
  const folderModelRead = async (folder) =>
    (await get(`/dev/folder-config?path=${encodeURIComponent(folder)}&provider=opencode`)).body.model || null;
  // No configured default, nothing saved: no model (never the first listed one).
  assert.equal(await folderModelRead(folderPlain), null, "Setup gets no model to preselect");
  // A CLI/API start without a model and nothing to resolve is refused and asks for a model.
  const noModel = await post("/session/start", {
    agent_id: "p486-no-model", agent_folder: folderPlain, session_name: "P486 no model", provider: "opencode" });
  assert.equal(noModel.status, 400, JSON.stringify(noModel.body));
  assert.match(noModel.body.error, /^Choose an OpenCode model/);
  // Owner walk 2026-11-14 (B-OC3 step 1): with no OpenCode model, Host Preferences saves only what changed, and the
  // OpenCode Host model stays empty. P645: an old client's background value is accepted and has no effect.
  const prefs = (body) => requestJson(host.baseUrl, "/dev/preferences", { method: "PUT", token: host.token, body });
  const hostOpencodeDefaults = async () => (await get("/dev/preferences")).body.session_defaults?.opencode || {};
  const switchOn = await prefs({ session_defaults: { opencode: { background_subagents: true } } });
  assert.equal(switchOn.status, 200, JSON.stringify(switchOn.body));
  assert.equal((await hostOpencodeDefaults()).model ?? null, null, "no OpenCode Host model");
  const afterPrefs = launchEnvs().length;
  await startSession("p645-after-prefs", folderPlain);
  await waitFor("launch after the old Host value", async () => launchEnvs().length > afterPrefs);
  assert.equal(launchEnvs().at(-1).OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, null, "the Host value has no effect");
  const otherSave = await prefs({ session_defaults: { notifications: { enabled: false } } });
  assert.equal(otherSave.status, 200, JSON.stringify(otherSave.body));
  assert.equal(await folderModelRead(folderPlain), null, "still no model to preselect");
  const switchOff = await prefs({ session_defaults: { opencode: { background_subagents: false } } });
  assert.equal(switchOff.status, 200, JSON.stringify(switchOff.body));
  // The folder's saved model.
  assert.equal(await folderModelRead(folderModel), "openai/gpt-6-sol", "the folder's saved model");
  // P812 Option A: legacy Host-saved OpenCode model in session_defaults is accepted on PUT for backward
  // compatibility, but does NOT override the official provider default when a folder has no saved model.
  const saved = await requestJson(host.baseUrl, "/dev/preferences", { method: "PUT", token: host.token,
    body: { session_defaults: { opencode: { model: "openai/gpt-6-luna", reasoning_effort: null, background_subagents: false } } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await folderModelRead(folderPlain), null, "P812: legacy Host saved model is ignored when folder has none");
  assert.equal(await folderModelRead(folderModel), "openai/gpt-6-sol", "the folder's model stays intact");
  // An emptied OpenCode model saves as no Host default.
  const cleared = await prefs({ session_defaults: { opencode: { model: null, reasoning_effort: null } } });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(await folderModelRead(folderPlain), null, "emptied: no Host model");
  const providerRow = async () => ((await get("/providers")).body.providers || []).find((entry) => entry.id === "opencode");
  assert.equal((await providerRow()).default_model, null, "no first-listed model as the provider default");
  // Engineer C (review of aa4668fe3): a saved OpenCode model that later leaves the catalog, no configured default:
  // saving only the switch still works and the stale model becomes no Host default.
  const resaved = await prefs({ session_defaults: { opencode: { model: "openai/gpt-6-luna", reasoning_effort: null } } });
  assert.equal(resaved.status, 200, JSON.stringify(resaved.body));
  assert.equal(await folderModelRead(folderPlain), null);
  writeOpencodeModels(null, ["openai/gpt-5.3-codex-spark", "openai/gpt-6-sol"]);
  await waitFor("saved model gone from the catalog", async () => (await folderModelRead(folderPlain)) === null);
  const staleSave = await prefs({ session_defaults: { opencode: { background_subagents: true } } });
  assert.equal(staleSave.status, 200, JSON.stringify(staleSave.body));
  assert.equal((await hostOpencodeDefaults()).model ?? null, null, "the stale model becomes no Host default");
  // A save that names a model not in the catalog is still refused.
  const unknown = await prefs({ session_defaults: { opencode: { model: "openai/gpt-6-luna" } } });
  assert.equal(unknown.status, 400, JSON.stringify(unknown.body));
  writeOpencodeModels(null);
  // OpenCode's own configured default comes first, before the folder's saved model.
  writeOpencodeModels("openai/gpt-5.3-codex-spark");
  await waitFor("configured default visible", async () => (await folderModelRead(folderModel)) === "openai/gpt-5.3-codex-spark");
  assert.equal(await folderModelRead(folderPlain), "openai/gpt-5.3-codex-spark");
  assert.equal((await providerRow()).default_model, "openai/gpt-5.3-codex-spark");
  // A start with the chosen model runs that model.
  const chosen = await post("/session/start", { agent_id: "p486-chosen", agent_folder: folderModel,
    session_name: "P486 chosen", provider: "opencode", model: "openai/gpt-6-luna" });
  assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
  assert.equal((await status(chosen.body.session_id)).model, "openai/gpt-6-luna");
  console.log("P645 retired Background subagents Host paths PASS: start, status, rows, History Resume, Host Preferences; default model order");
} catch (error) {
  console.error(logs.join("").slice(-8000));
  throw error;
} finally {
  if (host) await stopHost(host);
  rmSync(testRoot, { recursive: true, force: true });
}
