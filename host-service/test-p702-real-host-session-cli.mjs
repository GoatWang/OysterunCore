// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import http from "node:http";
import tls from "node:tls";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

// P698/P702 on the real Host process: a new Session's own CLI reaches its Host
// over the loopback listener named in its grant, after the listener proved the
// key recorded in the Host folder; a stranger cannot use the TLS upgrade from
// another address, and the plain Host API is unchanged.

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p702-host-")));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p702-agent");
const matrixLegacyPath = join(configDir, "matrix", "homeserver.db");
const matrixPath = join(configDir, "matrix", "homeserver.sqlite");
const dashboardPassword = "p702-test-password";
mkdirSync(agentFolder, { recursive: true });

process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p702=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p702=${Date.now()}`);
const { localListenerBindingPath, listenerPin } = await import("./host-listener-identity.mjs");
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
try {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);

  // The Host records its listener in its own folder, privately.
  const bindingPath = localListenerBindingPath(configDir);
  const binding = JSON.parse(readFileSync(bindingPath, "utf8"));
  assert.equal(statSync(bindingPath).mode & 0o777, 0o600);
  assert.equal(binding.version, 1);
  assert.equal(binding.port, port);
  assert.equal(binding.config_dir, configDir);
  assert.match(binding.pin, /^[0-9a-f]{64}$/);
  const health = await (await fetch(`${baseUrl}/health?cli_identity=1`)).json();
  assert.equal(listenerPin(health.cli_listener.certificate), binding.pin);
  assert.equal(health.cli_listener.identity, null, "an unregistered Host has no Cloud attestation");
  assert.equal((await (await fetch(`${baseUrl}/health`)).json()).cli_listener, undefined);

  // The TLS upgrade proves the same key and serves the ordinary Host API.
  const socket = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: "/cli-listener" });
    req.on("connect", (res, sock) => res.statusCode === 200 ? resolve(sock) : reject(new Error(String(res.statusCode))));
    req.on("error", reject);
    req.end();
  });
  const secure = await new Promise((resolve, reject) => {
    const conn = tls.connect({ socket, rejectUnauthorized: false, minVersion: "TLSv1.3" }, () => resolve(conn));
    conn.once("error", reject);
  });
  assert.equal(listenerPin(secure.getPeerCertificate().raw), binding.pin);
  secure.write("GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
  const reply = await new Promise(resolve => { let text = ""; secure.on("data", c => { text += c; }); secure.on("end", () => resolve(text)); });
  assert.match(reply, /^HTTP\/1\.1 200/);
  for (const path of ["/other", "/cli-listener?x=1"]) {
    const refused = await new Promise(resolve => {
      const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path });
      req.on("connect", res => resolve(res.statusCode));
      req.on("error", () => resolve("closed"));
      req.end();
    });
    assert.equal(refused, "closed", path);
  }

  const login = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password: dashboardPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;
  const start = await requestJson("/session/start", { method: "POST", token, body: {
    agent_id: "p702-agent", agent_folder: agentFolder, session_name: "P702 fixture", provider: "debug-fixture", model: "1s", permission_mode: "default" } });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const sessionId = start.body.session_id;
  const roomId = start.body.routec_matrix_binding_materialization?.binding?.matrix_room_id;
  assert.equal(typeof roomId, "string");

  // The fixture provider runs the product CLI with exactly the Session's runtime env.
  const command = { argv: ["sessions", "status"], expected_origin: baseUrl };
  const send = await requestJson("/session/send", { method: "POST", token,
    body: { session_id: sessionId, text: `P203_AUTHENTICATED_CLI_JSON ${JSON.stringify(command)}`, nickname: "Owner" } });
  assert.equal(send.status, 200, JSON.stringify(send.body));
  await waitFor("Matrix SQLite file", () => { try { statSync(matrixPath); return true; } catch { return false; } });
  db = new Database(matrixPath, { readonly: true });
  const row = await waitFor("controlled CLI reply", () => db.prepare(
    "SELECT content_json FROM matrix_events WHERE room_id = ? AND content_json LIKE ? LIMIT 1").get(roomId, "%P203 controlled CLI exit=%"));
  const body = JSON.parse(row.content_json).body;
  assert.match(body, /P203 controlled CLI exit=0 /, body);
  const result = JSON.parse(body.replace(/^P203 controlled CLI exit=0 /, ""));
  assert.equal(result.ok, true);
  assert.equal(result.result.session_id, sessionId);
  console.log(JSON.stringify({ p702_real_host: "PASS", port, pin: binding.pin, session_id: sessionId }));
} catch (error) {
  console.error(logs.join("").slice(-6000));
  throw error;
} finally {
  db?.close();
  child.kill("SIGTERM");
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once("exit", resolve); setTimeout(resolve, 5000); });
  rmSync(testRoot, { recursive: true, force: true });
}
