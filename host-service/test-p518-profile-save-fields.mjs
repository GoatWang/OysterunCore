// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P518 (Owner 2026-11-13, option B): each folder-config caller passes only its own
// fields. A Session Profile save of Notifications, Allowed paths or Telegram never
// writes provider, model or reasoning effort; a folder without a config stays
// resolved from Host Preferences, and stored values stay unchanged. Session Setup
// (PUT /agent/config) still writes the runtime defaults it is meant to write.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const RUNTIME_KEYS = ["provider", "model", "reasoning_effort"];

// ── Caller key sets (source) ─────────────────────────────────────────────
{
  const server = readFileSync(join(here, "server.mjs"), "utf8");
  const list = (name) => {
    const match = server.match(new RegExp(`const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`));
    assert(match, `${name} is declared`);
    return [...match[1].matchAll(/"([a-z_]+)"/g)].map((entry) => entry[1]);
  };
  const sessionProfileFields = list("SESSION_PROFILE_FOLDER_FIELDS");
  const websiteFields = list("WEBSITE_FOLDER_FIELDS");
  const modelSwitchFields = list("MODEL_SWITCH_FOLDER_FIELDS");
  assert.deepEqual(sessionProfileFields, [
    "notifications_enabled", "allowed_paths", "telegram_enabled",
    "telegram_send_tool_messages", "telegram_bot_token", "telegram_allowed_users",
  ]);
  assert.deepEqual(websiteFields, ["web_enabled", "web_access", "web_password", "web_root", "web_shared_owner_epoch"]);
  // P516: a confirmed live model switch may write only these.
  assert.deepEqual(modelSwitchFields, ["provider", "model", "reasoning_effort"]);
  const websiteFieldSet = new Set(websiteFields);
  for (const field of [...sessionProfileFields, ...modelSwitchFields]) {
    assert.equal(websiteFieldSet.has(field), false, `${field} must remain disjoint from WEBSITE_FOLDER_FIELDS`);
  }
  const calls = [...server.matchAll(/persistAgentConfigUpdates\(\s*[\s\S]*?\{\s*fields: ([A-Z_]+)/g)].map((entry) => entry[1]);
  const callCount = server.split("persistAgentConfigUpdates(").length - 2; // minus the definition
  assert.equal(callCount, 6, "six folder-config callers (including P849 cross-account Website safety reset)");
  assert.deepEqual(calls.sort(), [
    "ALL_FOLDER_CONFIG_FIELDS", "ALL_FOLDER_CONFIG_FIELDS", "MODEL_SWITCH_FOLDER_FIELDS",
    "SESSION_PROFILE_FOLDER_FIELDS", "WEBSITE_FOLDER_FIELDS", "WEBSITE_FOLDER_FIELDS",
  ]);
  const profileCall = server.slice(server.indexOf("persistAgentConfigUpdates(\n              session.cwd"));
  assert.match(profileCall.slice(0, 600), /fields: SESSION_PROFILE_FOLDER_FIELDS,\s*scaffoldRuntimeDefaults: false/);
  assert.doesNotMatch(server, /sessionProfileProviderConfig/);
  assert.match(server, /throw new Error\("persistAgentConfigUpdates requires the caller's fields"\)/);
  assert.match(server, /Folder config save does not write: /);
}

// ── HTTP: real Host with a debug-fixture live Session ────────────────────
const root = mkdtempSync(join(tmpdir(), "p518-profile-fields-"));
const configDir = join(root, "host");
const agentsRoot = join(root, "agents");
const freshFolder = join(agentsRoot, "fresh");
const storedFolder = join(agentsRoot, "stored");
mkdirSync(configDir);
mkdirSync(join(freshFolder, "docs"), { recursive: true });
mkdirSync(join(storedFolder, ".oysterun"), { recursive: true });
mkdirSync(join(storedFolder, "docs"));
const storedInterface = { type: "coding", provider: "codex", model: "gpt-6.1-sol", reasoning_effort: "low" };
writeFileSync(join(storedFolder, ".oysterun", "config.json"), JSON.stringify({
  interface: storedInterface, model: "gpt-6.1-sol", reasoning_effort: "low", workspace_policy: { root: "." },
}, null, 2));
const port = await new Promise((resolve) => {
  const listener = createServer();
  listener.listen(0, "127.0.0.1", () => {
    const port = listener.address().port;
    listener.close(() => resolve(port));
  });
});
writeFileSync(join(configDir, "config.json"), JSON.stringify({
  port, dashboard_user: "admin", dashboard_password_hash: hashDashboardPassword("p518-test-password"),
  default_browse_path: agentsRoot, debug_fixture_provider_enabled: true,
  device_id: "p518-boundary-test", device_token: "p518-boundary-test-credential", cloud_registration_state: "registered",
}));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_")));
Object.assign(env, { HOME: root, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1" });
const logs = [];
const child = spawn(process.execPath, ["server.mjs"], { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
const origin = `http://127.0.0.1:${port}`;
let token;
async function request(path, method = "GET", body) {
  const response = await fetch(origin + path, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}
const readFolderConfig = (folder) => JSON.parse(readFileSync(join(folder, ".oysterun", "config.json"), "utf8"));
const setupView = async (folder) => {
  const view = await request(`/dev/folder-config?path=${encodeURIComponent(folder)}`);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  return [view.body.provider, view.body.model, view.body.reasoningEffort];
};
const start = async (agentId, folder) => {
  const started = await request("/session/start", "POST", {
    agent_id: agentId, agent_folder: folder, provider: "debug-fixture", model: "0.5s", session_name: `P518 ${agentId}`,
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.session_id;
};
const profileSaves = (sessionId) => [
  { session_id: sessionId, notifications_enabled: true, persist_config: true },
  { session_id: sessionId, allowed_paths: ["docs"], persist_config: true },
  { session_id: sessionId, telegram: { send_tool_messages: true }, persist_config: true },
];
try {
  const deadline = Date.now() + 15000;
  while (true) {
    try { if ((await fetch(origin + "/health")).ok) break; } catch {}
    assert(Date.now() < deadline, "test server cold start timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const login = await request("/auth/login", "POST", { username: "admin", password: "p518-test-password" });
  assert.equal(login.status, 200); token = login.body.token;

  // A folder without a config: each Profile save writes its own field only and
  // Session Setup still preselects what Host Preferences gives it.
  const freshSession = await start("fresh", freshFolder);
  assert.equal(existsSync(join(freshFolder, ".oysterun", "config.json")), false);
  const beforeView = await setupView(freshFolder);
  for (const body of profileSaves(freshSession)) {
    const saved = await request("/session/profile-config", "PATCH", body);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const config = readFolderConfig(freshFolder);
    for (const key of RUNTIME_KEYS) {
      assert.equal(Object.hasOwn(config.interface || {}, key), false, `fresh: no interface.${key} after ${JSON.stringify(body)}`);
      assert.equal(Object.hasOwn(config, key), false, `fresh: no top-level ${key}`);
    }
    assert.deepEqual(await setupView(freshFolder), beforeView);
  }
  const fresh = readFolderConfig(freshFolder);
  assert.equal(fresh.notifications.enabled, true);
  assert(fresh.permissions.allowed_paths.includes("docs"), JSON.stringify(fresh.permissions));
  assert.equal(fresh.telegram.send_tool_messages, true);

  // A folder that already stores provider, model and effort keeps them unchanged.
  const storedSession = await start("stored", storedFolder);
  const storedView = await setupView(storedFolder);
  assert.equal(storedView[0], "codex");
  for (const body of profileSaves(storedSession)) {
    const saved = await request("/session/profile-config", "PATCH", body);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const config = readFolderConfig(storedFolder);
    assert.deepEqual(config.interface, storedInterface, `stored interface unchanged after ${JSON.stringify(body)}`);
    assert.equal(config.model, "gpt-6.1-sol");
    assert.equal(config.reasoning_effort, "low");
  }
  assert.deepEqual(await setupView(storedFolder), storedView);

  // Session Setup's folder save is the runtime-default writer and still writes them.
  const setupFolder = join(agentsRoot, "setup");
  mkdirSync(setupFolder);
  const setupSave = await request("/agent/config", "PUT", {
    agent_id: "setup", agent_folder: setupFolder, provider: "debug-fixture", model: "0.5s", notifications_enabled: true,
  });
  assert.equal(setupSave.status, 200, JSON.stringify(setupSave.body));
  const setupConfig = readFolderConfig(setupFolder);
  assert.equal(setupConfig.interface.provider, "debug-fixture");
  assert.equal(setupConfig.interface.model, "0.5s");
  assert.equal(setupConfig.notifications.enabled, true);
  console.log("P518 PASS: Profile Notifications/Allowed paths/Telegram saves write only their fields (fresh and stored folders); Setup still writes runtime defaults; every caller names its fields");
} catch (error) {
  console.error(logs.join("").slice(-6000));
  throw error;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", resolve);
    setTimeout(() => { child.kill("SIGKILL"); }, 2000).unref();
  });
  rmSync(root, { recursive: true, force: true });
}
