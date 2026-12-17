// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p242-http-"));
const configDir = join(root, "config");
const browseRoot = join(root, "agents");
const agentFolder = join(browseRoot, "p242-agent");
const password = "p242-test-password";
mkdirSync(agentFolder, { recursive: true });

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p242=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p242=${Date.now()}`
);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  device_id: "p242-http-host",
  device_token: "p242-boundary-credential",
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

const reservePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
const waitFor = async (label, read, timeoutMs = 20_000) => {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ""}`);
};
const request = async (base, path, { token, method = "GET", body } = {}) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
};

const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
const childEnv = { ...process.env };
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
]) delete childEnv[key];
Object.assign(childEnv, {
  HOME: root,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(here, ".."),
});
const logs = [];
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: here,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

let socket;
try {
  await waitFor("Host health", async () => (await fetch(`${base}/health`)).ok);
  const login = await request(base, "/auth/login", {
    method: "POST",
    body: { username: "admin", password },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;

  const readSnapshot = () =>
    request(base, "/sessions/collection?view=running", { token }).then(
      (result) => result.body
    );
  const readDelta = ({ collectionId, sinceRevision }) =>
    request(
      base,
      `/sessions/collection?view=running&collection_id=${encodeURIComponent(
        collectionId
      )}&since_revision=${sinceRevision}`,
      { token }
    ).then((result) => result.body);
  const client = createSessionDataController({
    scope: "second-authenticated-client",
    readCollectionSnapshot: readSnapshot,
    readCollectionDelta: readDelta,
    readDecoration: () => {
      throw new Error("Core admission must not await decoration");
    },
  });
  await client.refreshMetadata();
  assert.deepEqual(client.getSnapshot().rows, []);

  const events = [];
  const reconcileErrors = [];
  socket = new WebSocket(
    `ws://127.0.0.1:${port}/sessions/collection/stream`,
    { headers: { Cookie: `oysterun_dashboard_token=${encodeURIComponent(token)}` } }
  );
  socket.on("message", (raw) => {
    const event = JSON.parse(raw.toString());
    events.push(event);
    if (event.type === "sessions.collection.changed") {
      void client
        .reconcileCollection({ changed: true })
        .catch((error) => reconcileErrors.push(error));
    }
  });
  await waitFor("collection feed handshake", () =>
    events.find((event) => event.type === "sessions.collection.status")
  );

  const failed = await request(base, "/session/start", {
    method: "POST",
    token,
    body: {
      agent_id: "p242-agent",
      agent_folder: join(root, "missing-folder"),
      session_name: "P242 failed",
      provider: "debug-fixture",
      model: "0.5s",
    },
  });
  assert.equal(failed.status, 400);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(
    events.filter((event) => event.type === "sessions.collection.changed").length,
    0
  );
  assert.deepEqual((await readSnapshot()).rows, []);

  const startedAt = Date.now();
  const started = await request(base, "/session/start", {
    method: "POST",
    token,
    body: {
      agent_id: "p242-agent",
      agent_folder: agentFolder,
      session_name: "P242 admitted",
      provider: "debug-fixture",
      model: "0.5s",
      permission_mode: "default",
    },
  });
  if (started.status !== 200) {
    throw new Error(`start failed ${started.status}: ${JSON.stringify(started.body)}`);
  }
  const sessionId = started.body.session_id;
  const event = await waitFor("committed collection change", () =>
    events.find(
      (entry) =>
        entry.type === "sessions.collection.changed" &&
        entry.affected_session_ids?.includes(sessionId)
    )
  );
  assert(event.change_kinds.includes("create"));
  await client.reconcileCollection({ changed: true });
  assert.deepEqual(reconcileErrors, []);
  if (!client.getSnapshot().rows.some((row) => row.session_id === sessionId)) {
    throw new Error(
      `second client reconciliation omitted admitted row: ${JSON.stringify({
        client: client.getSnapshot(),
        host: await readSnapshot(),
        event,
      })}`
    );
  }
  await waitFor("second client row", () =>
    client.getSnapshot().rows.find((row) => row.session_id === sessionId)
  );
  assert(Date.now() - startedAt < 2_000, "create-to-visible exceeded two seconds");
  const admittedRow = client.getSnapshot().rows.find(
    (row) => row.session_id === sessionId
  );
  assert.equal(admittedRow.session_name, "P242 admitted");
  assert.equal(admittedRow.running, true);
  assert.equal("last_message_preview" in admittedRow, false);

  const bootstrap = await request(
    base,
    "/routec/matrix/host-scoped-cinny-session-bootstrap",
    {
      method: "POST",
      token,
      body: {
        route: "oysterun_host_scoped_cinny_session_bootstrap",
        session_id: sessionId,
        session_route_source: "clean_session_path",
        completed_turn_projection: {
          schema: "local_turn_completion.v1",
          transport: "matrix_unsigned",
        },
      },
    }
  );
  assert.equal(bootstrap.status, 200, JSON.stringify(bootstrap.body));
  assert.equal(bootstrap.body.binding.host_session_id, sessionId);
  assert.equal(bootstrap.body.binding.matrix_room_ready, true);

  const renamed = await request(base, "/session/rename", {
    method: "POST",
    token,
    body: { session_id: sessionId, session_name: "P242 renamed" },
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  await waitFor("second client rename", () =>
    client.getSnapshot().rows.find(
      (row) => row.session_id === sessionId && row.session_name === "P242 renamed"
    )
  );

  const stopped = await request(base, "/session/stop", {
    method: "POST",
    token,
    body: { session_id: sessionId },
  });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  await waitFor("running removal", () =>
    client.getSnapshot().rows.every((row) => row.session_id !== sessionId)
  );
  const all = await request(base, "/sessions/collection?view=all", { token });
  assert.equal(all.status, 200);
  assert.equal(
    all.body.rows.filter((row) => row.session_id === sessionId).length,
    1
  );
  assert.equal(
    all.body.rows.find((row) => row.session_id === sessionId).kind,
    "history"
  );
  // P295: History rows carry the Host-resolved real folder location so the
  // Resume Session page can match path spellings such as /var vs /private/var.
  assert.equal(
    all.body.rows.find((row) => row.session_id === sessionId).agent_folder_real_path,
    realpathSync(agentFolder)
  );

  console.log("P242 real Host collection integration checks passed");
} catch (error) {
  error.message = `${error.message}\nHost logs:\n${logs.join("").slice(-8000)}`;
  throw error;
} finally {
  try { socket?.close(); } catch {}
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  rmSync(root, { recursive: true, force: true });
}
