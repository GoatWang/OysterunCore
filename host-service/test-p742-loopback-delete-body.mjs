// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

// P742 on the real Host process: a Session's own CLI reaches its Host over the
// P702 loopback listener; every CLI request that carries a JSON body, including
// DELETE (chat loop delete, scheduler delete), must arrive with its body intact.

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p742-host-")));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p742-agent");
const matrixLegacyPath = join(configDir, "matrix", "homeserver.db");
const matrixPath = join(configDir, "matrix", "homeserver.sqlite");
const dashboardPassword = "p742-test-password";
mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });

process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p742=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p742=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
});

const reservePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
async function waitFor(label, check, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { const value = await check(); if (value) return value; } catch { /* retry */ }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
async function requestJson(path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, { method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) };
}

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const logs = [];
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_")));
Object.assign(childEnv, {
  HOME: testRoot,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: matrixLegacyPath,
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(__dirname, ".."),
});
const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", chunk => logs.push(chunk.toString()));
child.stderr.on("data", chunk => logs.push(chunk.toString()));

let db = null;
const results = [];
try {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  // As in test-p702-real-host-session-cli.mjs: the Session grant names the
  // listener binding, so start the Session only after the Host has written it.
  const { localListenerBindingPath } = await import("./host-listener-identity.mjs");
  await (await fetch(`${baseUrl}/health?cli_identity=1`)).json();
  let lastBinding = null;
  await waitFor("stable listener binding", async () => {
    let current = null; try { current = readFileSync(localListenerBindingPath(configDir), "utf8"); } catch { /* not yet */ }
    const stable = current !== null && current === lastBinding;
    lastBinding = current;
    if (!stable) await new Promise(resolve => setTimeout(resolve, 500));
    return stable;
  });
  const login = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;
  const start = await requestJson("/session/start", { method: "POST", token, body: {
    agent_id: "p742-agent", agent_folder: agentFolder, session_name: "P742 fixture", provider: "debug-fixture", model: "1s", permission_mode: "default" } });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const sessionId = start.body.session_id;
  const roomId = start.body.routec_matrix_binding_materialization?.binding?.matrix_room_id;
  assert.equal(typeof roomId, "string");

  // The fixture provider runs the product CLI with exactly the Session's runtime
  // env, so it takes the P702 loopback route (the same sendLocal as a terminal
  // CLI with a selected Host configuration).
  let seen = 0;
  async function cli(argv) {
    const send = await requestJson("/session/send", { method: "POST", token, body: { session_id: sessionId,
      text: `P203_AUTHENTICATED_CLI_JSON ${JSON.stringify({ argv: [...argv, "--json"], expected_origin: baseUrl })}`, nickname: "Owner" } });
    assert.equal(send.status, 200, JSON.stringify(send.body));
    await waitFor("Matrix SQLite file", () => { try { statSync(matrixPath); return true; } catch { return false; } });
    db ??= new Database(matrixPath, { readonly: true });
    const rows = await waitFor(`CLI reply ${seen + 1}`, () => {
      const all = db.prepare("SELECT content_json FROM matrix_events WHERE room_id = ? AND content_json LIKE ? ORDER BY rowid").all(roomId, "%P203 controlled CLI exit=%");
      return all.length > seen ? all : null;
    });
    const text = JSON.parse(rows[seen].content_json).body;
    seen += 1;
    const match = text.match(/^P203 controlled CLI exit=(\d+) ([\s\S]*)$/);
    assert.ok(match, text);
    let parsed = null; try { parsed = JSON.parse(match[2]); } catch { /* not JSON */ }
    const entry = { argv: argv.join(" "), exit: Number(match[1]), ok: parsed?.ok ?? false, error: parsed?.error?.message ?? (parsed ? null : match[2].slice(0, 300)), result: parsed?.result ?? null };
    results.push(entry);
    return entry;
  }
  const idOf = (result, ...keys) => { for (const key of keys) { const value = key.split(".").reduce((o, k) => o?.[k], result); if (typeof value === "string" && value) return value; } return null; };

  // Loop: create (POST), disable (PATCH with body), delete (DELETE with body).
  const loop = await cli(["chat", "loop", "create", "--interval", "1h", "--text", "P742 loop", "--enabled", "false"]);
  const loopId = idOf(loop.result, "schedule.id", "loop.id", "id", "schedule_id");
  assert.ok(loopId, JSON.stringify(loop));
  await cli(["chat", "loop", "disable", "--loop-id", loopId]);
  await cli(["chat", "loop", "delete", "--loop-id", loopId, "--confirm"]);
  const loops = await cli(["chat", "loop", "list"]);

  // Scheduler: delete (DELETE with a JSON body). The Host's delete route does
  // not read the body, so an unknown schedule must come back as "not found".
  const scheduleDelete = await cli(["scheduler", "delete", "--schedule-id", "p742-missing-schedule", "--confirm"]);

  // Mail: send (POST), delete (DELETE without body).
  writeFileSync(join(agentFolder, "p742.html"), "<p>P742</p>");
  const mail = await cli(["mail", "send", "--title", "P742 mail", "--html-file", join(agentFolder, "p742.html")]);
  const mailId = idOf(mail.result, "mail.id", "mail_id", "id", "item.id");
  assert.ok(mailId, JSON.stringify(mail));
  await cli(["mail", "delete", "--mail-id", mailId, "--confirm"]);

  console.log(JSON.stringify({ p742_results: results.map(({ result, ...rest }) => rest) }, null, 1));
  for (const entry of results) {
    if (entry.argv.startsWith("scheduler delete")) continue;
    assert.equal(entry.exit, 0, `${entry.argv}: ${entry.error}`);
  }
  const remaining = (loops.result?.schedules || []).map(row => row.id);
  assert.ok(!remaining.includes(loopId), `loop ${loopId} still listed after delete`);
  assert.notEqual(scheduleDelete.exit, 0);
  assert.match(scheduleDelete.error, /\(404\)/, scheduleDelete.error);
  assert.doesNotMatch(logs.join(""), /Invalid JSON body/);
  console.log(JSON.stringify({ p742_loopback_delete_body: "PASS", port, session_id: sessionId }));
} catch (error) {
  console.error(JSON.stringify({ p742_results: results.map(({ result, ...rest }) => rest) }, null, 1));
  console.error(logs.join("").slice(-4000));
  throw error;
} finally {
  db?.close();
  child.kill("SIGTERM");
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once("exit", resolve); setTimeout(resolve, 5000); });
  rmSync(testRoot, { recursive: true, force: true });
}
