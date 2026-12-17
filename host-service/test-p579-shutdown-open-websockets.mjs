// P579: every `service:stop` with a browser open ended in "Host service did
// not stop in time; sending SIGKILL". Host shutdown closed every store, then
// waited in server.close for every open connection: the browser's feed
// WebSockets, and in-flight requests such as a Matrix sync long poll, which
// the Managed WebRTC bridge also sends to the Host's own port. A real Host
// process with such connections now exits by itself after SIGTERM, well
// within the stop script's 20 s wait.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
// The stop script waits 20 s (wait_for_exit: 40 x 0.5 s) before SIGKILL.
const EXIT_BUDGET_MS = 10_000;
const DASHBOARD_PASSWORD = "p579-test-password";
const FEEDS = [
  "/notifications/complete-message",
  "/notifications/mail",
  "/notifications/agent",
  "/sessions/collection/stream",
];

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function startHost(label) {
  const root = mkdtempSync(join(tmpdir(), `p579-${label}-`));
  const configDir = join(root, "config");
  const browseRoot = join(root, "agents");
  mkdirSync(join(browseRoot, "p579-agent"), { recursive: true });
  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig } = await import(`./config.mjs?p579=${label}-${Date.now()}`);
  const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p579=${label}-${Date.now()}`);
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(DASHBOARD_PASSWORD),
    default_browse_path: browseRoot,
    device_id: "p579-boundary-host",
    device_token: ["p579", "boundary", "credential"].join("-"),
    cloud_registration_state: "registered",
    debug_fixture_provider_enabled: true,
  });
  if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

  const port = await reservePort();
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("OYSTERUN_")) delete env[key];
  }
  Object.assign(env, {
    HOME: root,
    CODEX_HOME: join(root, ".codex"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: dirname(hostServiceDir),
  });
  const logs = [];
  const child = spawn(process.execPath, ["server.mjs"], { cwd: hostServiceDir, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (!ready && Date.now() < deadline && child.exitCode === null) {
    try { ready = (await fetch(`${base}/health`)).ok; } catch {}
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(ready, true, logs.join(""));
  const login = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: DASHBOARD_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  return {
    root, browseRoot, port, base, token, child, logs, exited,
    async stopAndExpectCleanExit(what) {
      const signalledAt = Date.now();
      child.kill("SIGTERM");
      const result = await Promise.race([
        exited,
        new Promise((resolve) => setTimeout(() => resolve("still running"), EXIT_BUDGET_MS)),
      ]);
      const output = logs.join("");
      assert.notEqual(result, "still running", `Host still running ${EXIT_BUDGET_MS} ms after SIGTERM with ${what}\n${output.slice(-3000)}`);
      assert.deepEqual(result, { code: 0, signal: null }, output);
      assert.ok(Date.now() - signalledAt < EXIT_BUDGET_MS);
      // The Host closed every store before ending the connections.
      assert.match(output, /Matrix WAL shutdown checkpoint: \{\s*status: 'checkpointed'/, output);
      assert.doesNotMatch(output, /Fatal runtime|unhandledRejection|database connection is not open/, output);
    },
    async cleanup() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("P579 a Host with open signed-in WebSockets exits by itself after SIGTERM, without a fatal error", async () => {
  const host = await startHost("feeds");
  const sockets = [];
  try {
    // Open each feed the way the web client does and wait for its first frame:
    // the socket is signed in and stays open.
    const opened = await Promise.all(FEEDS.map((pathname) => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${host.port}${pathname}`, {
        headers: { Cookie: `oysterun_dashboard_token=${encodeURIComponent(host.token)}` },
      });
      sockets.push(ws);
      ws.once("error", (error) => reject(new Error(`${pathname}: ${error.message}`)));
      ws.once("message", (data) => {
        const frame = JSON.parse(data.toString());
        assert.notEqual(frame.type, "error", `${pathname} signed in: ${data}`);
        // Wrapped: resolving with the close promise itself would wait for the close.
        resolve({ closed: new Promise((resolveClose) => ws.once("close", () => resolveClose(pathname))) });
      });
    })));
    await host.stopAndExpectCleanExit(`${FEEDS.length} open WebSockets`);
    assert.deepEqual((await Promise.all(opened.map(({ closed }) => closed))).sort(), [...FEEDS].sort());
  } finally {
    for (const ws of sockets) ws.terminate();
    await host.cleanup();
  }
});

test("P579 a Host with an in-flight Matrix sync long poll on its loopback port exits by itself after SIGTERM", async () => {
  // No browser: one loopback client holds a Matrix sync long poll, the request
  // the Managed WebRTC bridge sends to the Host's own port for a tunnel browser.
  const host = await startHost("long-poll");
  try {
    const json = async (path, { method = "GET", token, body } = {}) => {
      const response = await fetch(`${host.base}${path}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    const started = await json("/session/start", {
      method: "POST",
      token: host.token,
      body: {
        agent_id: "p579-agent",
        agent_folder: join(host.browseRoot, "p579-agent"),
        session_name: "P579 long poll",
        provider: "debug-fixture",
        model: "0.5s",
        permission_mode: "default",
      },
    });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const bootstrap = await json("/routec/matrix/host-scoped-cinny-session-bootstrap", {
      method: "POST",
      token: host.token,
      body: {
        route: "oysterun_host_scoped_cinny_session_bootstrap",
        session_id: started.body.session_id,
        session_route_source: "clean_session_path",
        completed_turn_projection: { schema: "local_turn_completion.v1", transport: "matrix_unsigned" },
      },
    });
    assert.equal(bootstrap.status, 200, JSON.stringify(bootstrap.body));
    const matrixToken = bootstrap.body.session.accessToken;
    const first = await json("/_matrix/client/v3/sync?timeout=0", { token: matrixToken });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(typeof first.body.next_batch, "string");

    let settled = false;
    const longPoll = fetch(
      `${host.base}/_matrix/client/v3/sync?since=${encodeURIComponent(first.body.next_batch)}&timeout=30000`,
      { headers: { Authorization: `Bearer ${matrixToken}` } }
    ).then((response) => response.text()).finally(() => { settled = true; });
    longPoll.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(settled, false, "the sync long poll is still waiting when the Host is signalled");
    await host.stopAndExpectCleanExit("an in-flight Matrix sync long poll");
  } finally {
    await host.cleanup();
  }
});

test("P579 Host shutdown ends every WebSocket client and every remaining HTTP connection", () => {
  const source = readFileSync(join(hostServiceDir, "server.mjs"), "utf8");
  const created = [...source.matchAll(/const (\w+) = new WebSocketServer\(/g)].map((match) => match[1]).sort();
  const list = source.match(/const HOST_WEBSOCKET_SERVERS = \[([^\]]*)\];/);
  assert.ok(list, "server.mjs names its WebSocket servers in HOST_WEBSOCKET_SERVERS");
  const listed = list[1].split(",").map((name) => name.trim()).filter(Boolean).sort();
  assert.deepEqual(listed, created, "every WebSocket server is in HOST_WEBSOCKET_SERVERS");
  const shutdown = source.match(/async function runHostShutdownSequence\(signal\) \{[\s\S]*?\n\}\n/)[0];
  assert.match(
    shutdown,
    /server\.close\([\s\S]*for \(const socketServer of HOST_WEBSOCKET_SERVERS\) \{\s*for \(const client of socketServer\.clients\) client\.terminate\(\);\s*\}\s*server\.closeAllConnections\(\);/
  );
});
