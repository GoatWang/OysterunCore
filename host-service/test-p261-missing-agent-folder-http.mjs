// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, existsSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const root = mkdtempSync(join(tmpdir(), "p261-http-"));
const configDir = join(root, "host"), folder = join(root, "agents", "source");
mkdirSync(configDir); mkdirSync(folder, { recursive: true });
const port = await new Promise((resolve) => {
  const listener = createServer();
  listener.listen(0, "127.0.0.1", () => {
    const port = listener.address().port;
    listener.close(() => resolve(port));
  });
});
writeFileSync(join(configDir, "config.json"), JSON.stringify({
  port, dashboard_user: "admin", dashboard_password_hash: hashDashboardPassword("p261-test-password"),
  default_browse_path: dirname(folder), debug_fixture_provider_enabled: true,
  device_id: "p261-boundary-test", device_token: "p261-boundary-test-credential", cloud_registration_state: "registered",
}));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_")));
Object.assign(env, { HOME: root, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1" });
const child = spawn(process.execPath, ["server.mjs"], { cwd: dirname(fileURLToPath(import.meta.url)), env, stdio: "ignore" });
const origin = `http://127.0.0.1:${port}`;
let token;
async function request(path, method = "GET", body) {
  const response = await fetch(origin + path, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}
try {
  const deadline = Date.now() + 15000;
  while (true) {
    try { if ((await fetch(origin + "/health")).ok) break; } catch {}
    assert(Date.now() < deadline, "test server cold start timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const login = await request("/auth/login", "POST", { username: "admin", password: "p261-test-password" });
  assert.equal(login.status, 200); token = login.body.token;
  const payload = { agent_id: "source", agent_folder: folder, provider: "debug-fixture", model: "0.5s", session_name: "P261 source" };
  const start = await request("/session/start", "POST", payload);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const id = start.body.session_id;
  const availability = () => request("/sessions/matrix-transcripts?agent_id=source");
  const before = (await availability()).body.resume_dispositions.find((row) => row.session_id === id);
  renameSync(folder, `${folder}-held`);
  const live = await request("/sessions/collection");
  assert.equal(live.body.rows.find((row) => row.session_id === id).kind, "running");
  assert.equal((await request("/session/stop", "POST", { session_id: id })).status, 200);
  const history = await request("/sessions/history");
  assert(history.body.sessions.some((row) => row.session_id === id));
  assert.equal((await request("/sessions/collection")).body.rows.find((row) => row.session_id === id).kind, "history");
  const missing = (await availability()).body.resume_dispositions.find((row) => row.session_id === id);
  assert.equal(missing.resume_unavailable_reason, "agent_folder_missing");
  assert.equal(missing.resume_supported, false);
  for (const [path, method, body] of [
    ["/session/resume", "POST", { ...payload, source_session_id: id, session_id: id }],
    ["/agent/config", "PUT", payload],
  ]) {
    const failed = await request(path, method, body);
    assert.equal(failed.body.code, "agent_folder_missing", JSON.stringify(failed.body));
    assert.doesNotMatch(failed.body.error, /ENOENT|realpath/);
    assert.equal(existsSync(folder), false);
  }
  assert(!(await request("/sessions/collection")).body.rows.some((row) => row.kind === "running"));
  renameSync(`${folder}-held`, folder);
  const restored = (await availability()).body.resume_dispositions.find((row) => row.session_id === id);
  assert.equal(before.resume_supported, false, "an existing folder alone cannot replace a Matrix timeline");
  assert.equal(restored.resume_supported, true, "restoration reruns eligibility after the stop committed its timeline");
  console.log("P261 HTTP PASS: live membership, stopped retention, fresh path reads, both failure endpoints, no new runtime/folder, restoration eligibility");
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", resolve);
    setTimeout(() => { child.kill("SIGKILL"); }, 2000).unref();
  });
  rmSync(root, { recursive: true });
}
