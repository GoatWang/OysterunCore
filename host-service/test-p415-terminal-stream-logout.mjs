// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

// P415: a Host terminal stream is usable only while the dashboard login that
// opened it is valid. Logging out closes that login's streams (other logins keep
// theirs), a reconnect with the ended login is refused, and a password change
// ends every stream. Runs a real Host process with a real tmux.
const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p415-logout-"));
// tmux sockets live under $HOME/.otx; Unix socket paths must stay short.
const shortHome = mkdtempSync("/tmp/p415-h-");
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const logPath = join(testRoot, "host.log");
const dashboardPassword = "p415-logout-password";
mkdirSync(browseRoot, { recursive: true });

const tmux = spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
assert(tmux, "tmux is required on PATH for the P415 logout test");

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p415=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p415=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

async function reservePort() {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolvePort(address.port));
    });
  });
}

function buildEnv(port) {
  const env = {
    ...process.env,
    HOME: shortHome,
    SHELL: "/bin/sh",
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_REPO_ROOT: repoRoot,
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_TMUX_COMMAND: tmux,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(testRoot, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(testRoot, "matrix", "media"),
  };
  for (const key of [
    "OYSTERUN_ROUTEC_STACK_NAME",
    "OYSTERUN_STACK_NAME",
    "OYSTERUN_STACK",
    "OYSTERUN_RELEASE_STACK",
    "OYSTERUN_ROUTEC_STACK_ROOT",
    "OYSTERUN_HOST_ORIGIN",
    "OYSTERUN_SESSION_ID",
    "OYSTERUN_AGENT_ID",
    "OYSTERUN_CAPABILITY_TOKEN",
    "OYSTERUN_MAIL_WRITE_TOKEN",
    "OYSTERUN_CLI_BIN",
  ]) {
    delete env[key];
  }
  return env;
}

async function waitFor(label, fn, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      // keep waiting
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}\n${readFileSync(logPath, "utf8").slice(-3000)}`);
}

async function postJson(baseUrl, path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
  return {
    status: response.status,
    body: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";", 1)[0] || "",
  };
}

function openStream(baseUrl, terminalId, cookie) {
  const url = new URL("/terminal/stream", baseUrl);
  url.protocol = "ws:";
  url.search = new URLSearchParams({ terminal_id: terminalId, cols: "80", rows: "24" }).toString();
  const socket = new WebSocket(url, { headers: { Origin: baseUrl, Cookie: cookie } });
  const record = { socket, messages: [], output: "", closeCode: null };
  socket.on("message", (data, isBinary) => {
    if (isBinary) record.output += Buffer.from(data).toString("utf8");
    else record.messages.push(JSON.parse(String(data)));
  });
  socket.on("close", (code) => {
    record.closeCode = code;
  });
  socket.on("error", () => {});
  record.seeded = () => record.messages.some((m) => m.type === "seed");
  return record;
}

function terminalMetadataFiles(root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...terminalMetadataFiles(path));
    else if (entry.name.endsWith(".terminal.json")) files.push(path);
  }
  return files;
}

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const logHandle = openSync(logPath, "a");
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: hostServiceDir,
  env: buildEnv(port),
  stdio: ["ignore", logHandle, logHandle],
});
closeSync(logHandle);

let terminalId = null;
try {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const loginA = await postJson(baseUrl, "/auth/login", null, { username: "admin", password: dashboardPassword });
  const loginB = await postJson(baseUrl, "/auth/login", null, { username: "admin", password: dashboardPassword });
  assert.equal(loginA.status, 200);
  assert.equal(loginB.status, 200);
  const tokenA = loginA.body.token;
  const tokenB = loginB.body.token;

  const started = await postJson(baseUrl, "/terminal/start", tokenA, {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  terminalId = started.body.terminal.terminal_id;

  const streamA = openStream(baseUrl, terminalId, loginA.cookie);
  const streamB = openStream(baseUrl, terminalId, loginB.cookie);
  await waitFor("both streams attached", () => streamA.seeded() && streamB.seeded());

  // Logging out login A ends A's stream at once; B's stream keeps working.
  const logout = await postJson(baseUrl, "/auth/logout", tokenA, {});
  assert.equal(logout.status, 200);
  await waitFor("A closed after logout", () => streamA.closeCode !== null, 5_000);
  assert.equal(streamA.closeCode, 4001);
  assert(streamA.messages.some((m) => m.error === "Dashboard login ended"));
  assert.equal(streamB.closeCode, null, "another login's stream stays open");
  streamB.socket.send(Buffer.from("echo still-$((40+2))\r"), { binary: true });
  await waitFor("B still usable", () => streamB.output.includes("still-42"));

  // A reconnect with the ended login is refused.
  const again = openStream(baseUrl, terminalId, loginA.cookie);
  await waitFor("reconnect refused", () => again.closeCode !== null, 5_000);
  assert.equal(again.closeCode, 4001);
  assert.equal(again.seeded(), false);

  // A password change ends every login, and with it every stream.
  const changed = await postJson(baseUrl, "/auth/change-password", tokenB, {
    old_password: dashboardPassword,
    new_password: `${dashboardPassword}-2`,
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  await waitFor("B closed after password change", () => streamB.closeCode !== null, 5_000);
  assert.equal(streamB.closeCode, 4001);

  console.log("PASS P415 terminal streams end with their dashboard login (logout, password change) and refuse reconnect");
} finally {
  child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  for (const metadataPath of terminalMetadataFiles(shortHome)) {
    const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
    if (metadata.socket_path) spawnSync(tmux, ["-S", metadata.socket_path, "kill-server"]);
  }
  rmSync(testRoot, { recursive: true, force: true });
  rmSync(shortHome, { recursive: true, force: true });
}
