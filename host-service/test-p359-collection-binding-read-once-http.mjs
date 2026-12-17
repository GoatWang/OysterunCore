// P359: a real Host rebuilding the Session collection from a production-sized
// fixture parses the room-binding file at most once, and only after the file
// changed. The reads are counted inside the Host process by a preload.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p359-http-"));
const configDir = join(root, "config");
const browseRoot = join(root, "agents");
const liveFolder = join(browseRoot, "p359-live");
const readCountPath = join(root, "binding-reads.log");
const preloadPath = join(root, "count-binding-reads.mjs");
const password = "p359-test-password";
const HISTORY_COUNT = 100;
const BINDING_COUNT = 513;
mkdirSync(liveFolder, { recursive: true });
writeFileSync(readCountPath, "");
writeFileSync(
  preloadPath,
  `import fs, { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const original = fs.readFileSync;
fs.readFileSync = function (path, ...rest) {
  if (String(path).endsWith("routec-matrix-bindings.json")) {
    appendFileSync(process.env.P359_BINDING_READ_LOG, "read\\n");
  }
  return original.call(this, path, ...rest);
};
syncBuiltinESMExports();
`
);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p359=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p359=${Date.now()}`
);
const { buildRouteCMatrixActorRegistry } = await import(
  `./matrix-room-binding.mjs?p359=${Date.now()}`
);
const { hostStoragePath } = await import(`./storage-layout.mjs?p359=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  device_id: "p359-http-host",
  device_token: "p359-boundary-credential",
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

// Synthetic production shape: 100 History records (the Host keeps 100) and a
// binding file of 513 entries, most of them for Sessions no longer listed.
function fixtureBinding(index) {
  const sessionId = `p359-history-${String(index).padStart(3, "0")}`;
  const agentId = `p359-agent-${index % 7}`;
  const session = { id: sessionId, provider: index % 2 ? "codex" : "claude" };
  const matrixUserId = `@oysterun-${agentId}-${sessionId}:oysterun.local`;
  return {
    host_session_id: sessionId,
    parent_session_id: null,
    host_agent_id: agentId,
    host_session_name: `P359 history ${index}`,
    provider_id: session.provider,
    matrix_room_id: `!oysterun-routec-${sessionId}:oysterun.local`,
    matrix_room_ready: true,
    binding_source: "host_session_id_deterministic_room",
    matrix_user_id: matrixUserId,
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    committed_transcript_truth: "matrix_room_timeline",
    host_truth_scope: ["session_metadata", "matrix_room_binding"],
    routec_matrix_actor_registry: buildRouteCMatrixActorRegistry({
      session,
      agentId,
      matrixUserId,
    }),
  };
}
const bindingStore = {};
for (let index = 0; index < BINDING_COUNT; index += 1) {
  const binding = fixtureBinding(index);
  bindingStore[binding.host_session_id] = binding;
}
const historyRecords = Array.from({ length: HISTORY_COUNT }, (_, index) => {
  const binding = bindingStore[`p359-history-${String(index).padStart(3, "0")}`];
  const agentFolder = join(browseRoot, `history-${index % 7}`);
  mkdirSync(agentFolder, { recursive: true });
  return {
    session_id: binding.host_session_id,
    session_name: binding.host_session_name,
    agent_id: binding.host_agent_id,
    agent_folder: agentFolder,
    runtime: "debug-fixture",
    model: "0.5s",
    created_at: new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString(),
    last_active_at: new Date(Date.UTC(2026, 9, 1, 0, index)).toISOString(),
  };
});
for (const [name, value] of [
  ["routec-matrix-bindings.json", bindingStore],
  ["session-history.json", historyRecords],
]) {
  const path = hostStoragePath(configDir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const reservePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
const waitFor = async (label, read, timeoutMs = 30_000) => {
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
  P359_BINDING_READ_LOG: readCountPath,
});
const logs = [];
const child = spawn(
  process.execPath,
  ["--import", pathToFileURL(preloadPath).href, "server.mjs"],
  { cwd: here, env: childEnv, stdio: ["ignore", "pipe", "pipe"] }
);
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

let token;
const request = async (path, { method = "GET", body } = {}) => {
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
const bindingReads = () =>
  readFileSync(readCountPath, "utf-8").split("\n").filter(Boolean).length;
const readCollection = async () => {
  const before = bindingReads();
  const result = await request("/sessions/collection?view=all");
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return { rows: result.body.rows, reads: bindingReads() - before };
};
const bindingFile = () => hostStoragePath(configDir, "routec-matrix-bindings.json");
const rewriteBindingsOutsideHost = (mutate) => {
  const store = JSON.parse(readFileSync(bindingFile(), "utf-8"));
  mutate(store);
  const staged = `${bindingFile()}.outside`;
  writeFileSync(staged, `${JSON.stringify(store, null, 2)}\n`);
  renameSync(staged, bindingFile());
};

test.after(async () => {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  rmSync(root, { recursive: true, force: true });
});

const liveSessionIds = [];

test("real Host collection rebuild reads the binding file at most once", async (t) => {
  try {
    await waitFor("Host health", async () => (await fetch(`${base}/health`)).ok);
    const login = await request("/auth/login", {
      method: "POST",
      body: { username: "admin", password },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    token = login.body.token;
    assert.ok(existsSync(bindingFile()), "fixture binding file must be in the Host storage");

    for (const name of ["P359 live A", "P359 live B"]) {
      const started = await request("/session/start", {
        method: "POST",
        body: {
          agent_id: "p359-live-agent",
          agent_folder: liveFolder,
          session_name: name,
          provider: "debug-fixture",
          model: "0.5s",
          permission_mode: "default",
        },
      });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      liveSessionIds.push(started.body.session_id);
    }
    await waitFor("live rows admitted", async () => {
      const { rows } = await readCollection();
      return liveSessionIds.every((id) =>
        rows.some((row) => row.session_id === id && row.kind !== "history")
      );
    });

    await t.test("unchanged file: repeated rebuilds read nothing", async () => {
      const first = await readCollection();
      const second = await readCollection();
      assert.equal(first.reads, 0);
      assert.equal(second.reads, 0);
      // P817: Host retains up to 1,000 history records across folders, so all HISTORY_COUNT rows stay alongside live Sessions.
      assert.equal(
        first.rows.filter((row) => row.kind === "history").length,
        HISTORY_COUNT
      );
      assert.deepEqual(second.rows, first.rows);
    });

    await t.test("outside rewrite with the same content: one read, same rows", async () => {
      const cached = await readCollection();
      rewriteBindingsOutsideHost(() => {});
      const fresh = await readCollection();
      assert.equal(fresh.reads, 1);
      assert.deepEqual(fresh.rows, cached.rows);
      assert.equal((await readCollection()).reads, 0);
    });

    await t.test("outside binding removal shows in the next rebuild", async () => {
      const target = "p359-history-010";
      const before = (await readCollection()).rows.find(
        (row) => row.session_id === target
      );
      assert.notEqual(before.resume_unavailable_reason, "matrix_timeline_missing");
      rewriteBindingsOutsideHost((store) => {
        delete store[target];
      });
      const after = await readCollection();
      assert.equal(after.reads, 1);
      const row = after.rows.find((entry) => entry.session_id === target);
      assert.equal(row.resume_supported, false);
      assert.equal(row.resume_unavailable_reason, "matrix_timeline_missing");
    });

    await t.test("outside change to a live binding shows in the next rebuild", async () => {
      const target = liveSessionIds[1];
      rewriteBindingsOutsideHost((store) => {
        store[target] = { ...store[target], host_agent_id: "p359-other-agent" };
      });
      const after = await readCollection();
      assert.equal(after.reads, 1);
      assert.equal(
        after.rows.some((row) => row.session_id === target && row.kind !== "history"),
        false
      );
    });

    await t.test("Host write for a new Session is listed without a read", async () => {
      await readCollection();
      const started = await request("/session/start", {
        method: "POST",
        body: {
          agent_id: "p359-live-agent",
          agent_folder: liveFolder,
          session_name: "P359 live C",
          provider: "debug-fixture",
          model: "0.5s",
          permission_mode: "default",
        },
      });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      const sessionId = started.body.session_id;
      const before = bindingReads();
      const listed = await waitFor("new live row", async () => {
        const { rows } = await readCollection();
        return rows.find((row) => row.session_id === sessionId && row.kind !== "history");
      });
      assert.equal(listed.session_name, "P359 live C");
      assert.equal(bindingReads() - before, 0);
      const stored = JSON.parse(readFileSync(bindingFile(), "utf-8"));
      assert.equal(stored[sessionId].host_session_id, sessionId);
      assert.equal(Object.keys(stored).length >= BINDING_COUNT, true);
    });
  } catch (error) {
    error.message = `${error.message}\nHost logs:\n${logs.join("").slice(-8000)}`;
    throw error;
  }
});
