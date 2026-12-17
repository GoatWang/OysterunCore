// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { hostStoragePath } from "./storage-layout.mjs";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p199-history-"));
const configDir = join(testRoot, "config");
const agentRoot = join(testRoot, "agents");
const dashboardPassword = "p199-test-password";
const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;

const sessionHistory = await import(`./session-history.mjs?p199=${Date.now()}`);
const { writeConfig } = await import(`./config.mjs?p199=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p199=${Date.now()}`
);

function sessionId(index) {
  return `p199-session-${String(index).padStart(3, "0")}`;
}

function timestamp(index) {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
}

function agentFolder(index) {
  return join(agentRoot, sessionId(index));
}

for (let index = 0; index <= 101; index += 1) {
  mkdirSync(agentFolder(index), { recursive: true });
}

writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: agentRoot,
});

if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((err) => {
        if (err) reject(err);
        else resolve(address.port);
      });
    });
  });
}

async function waitFor(label, fn, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`
  );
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

await test("P199 retains unique allowlisted records under P817 per-folder/total caps and supports update/delete", () => {
  for (let index = 0; index <= 100; index += 1) {
    sessionHistory.saveSessionRecord({
      session_id: sessionId(index),
      session_name: `P199 session ${index}`,
      parent_session_id: index === 100 ? sessionId(99) : undefined,
      agent_id: "p199-agent",
      agent_folder: agentFolder(index),
      runtime: "codex",
      created_at: timestamp(index),
      last_active_at: timestamp(index),
      forbidden_extra_field: "must not persist",
    });
  }

  // P817: 101 distinct folders are all retained in Host storage (30/folder, 1,000 total),
  // while GET /sessions/history (without folder) stays capped at 100 newest for the sidebar.
  const initiallyRetained = sessionHistory.getSessionHistory();
  assert.equal(initiallyRetained.length, 101);
  assert.deepEqual(
    initiallyRetained.map((record) => record.session_id),
    Array.from({ length: 101 }, (_, offset) => sessionId(100 - offset))
  );
  assert.equal(
    new Set(initiallyRetained.map((record) => record.session_id)).size,
    101
  );
  assert.equal(
    Object.hasOwn(initiallyRetained[0], "forbidden_extra_field"),
    false
  );
  assert.equal(initiallyRetained[0].parent_session_id, sessionId(99));

  // P391: metadata without real activity must neither promote nor retain an old row.
  sessionHistory.updateSessionRecord(sessionId(50), { session_name: "metadata only" });
  assert.deepEqual(sessionHistory.getSessionHistory().map(row => row.session_id), initiallyRetained.map(row => row.session_id));
  assert.equal(sessionHistory.getSessionHistory().find(row => row.session_id === sessionId(50)).last_active_at, timestamp(50));
  sessionHistory.updateSessionRecord(sessionId(50), {
    session_name: "P199 session 50 updated",
    last_active_at: timestamp(1000),
  });
  const afterUpdate = sessionHistory.getSessionHistory();
  assert.equal(afterUpdate.length, 101);
  assert.equal(afterUpdate[0].session_id, sessionId(50));
  assert.equal(afterUpdate[0].session_name, "P199 session 50 updated");
  assert.equal(
    afterUpdate.filter((record) => record.session_id === sessionId(50)).length,
    1
  );

  sessionHistory.deleteSessionRecord(sessionId(99));
  const afterDelete = sessionHistory.getSessionHistory();
  assert.equal(afterDelete.length, 100);
  assert.equal(
    afterDelete.some((record) => record.session_id === sessionId(99)),
    false
  );
  assert.equal(
    afterDelete.find((record) => record.session_id === sessionId(100))
      ?.parent_session_id,
    sessionId(99)
  );

  sessionHistory.saveSessionRecord({
    session_id: sessionId(101),
    session_name: "P199 session 101",
    agent_id: "p199-agent",
    agent_folder: agentFolder(101),
    runtime: "codex",
    created_at: timestamp(1001),
    last_active_at: timestamp(1001),
  });
  const finalHistory = sessionHistory.getSessionHistory();
  assert.equal(finalHistory.length, 101);
  assert.equal(finalHistory[0].session_id, sessionId(101));
  assert.equal(
    new Set(finalHistory.map((record) => record.session_id)).size,
    101
  );
  assert.deepEqual(
    new Set(finalHistory.map((record) => record.session_id)),
    new Set([
      ...Array.from({ length: 99 }, (_, offset) => sessionId(offset)),
      sessionId(100),
      sessionId(101),
    ])
  );
});

await test(
  "P199 authenticated core history route returns 100 eligible rows without previews",
  async () => {
    const port = await reservePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const logs = [];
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
    ]) {
      delete childEnv[key];
    }
    Object.assign(childEnv, {
      HOME: testRoot,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_PORT: String(port),
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(
        configDir,
        "matrix",
        "homeserver.json"
      ),
      OYSTERUN_BOUNDARY_TEST: "1",
      OYSTERUN_REPO_ROOT: join(__dirname, ".."),
    });
    const child = spawn(process.execPath, ["server.mjs"], {
      cwd: __dirname,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
    child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

    try {
      await waitFor("P199 test Host health", async () => {
        const response = await fetch(`${baseUrl}/health`);
        return response.ok;
      });
      const login = await requestJson(baseUrl, "/auth/login", {
        method: "POST",
        body: { username: "admin", password: dashboardPassword },
      });
      assert.equal(login.status, 200, JSON.stringify(login.body));
      assert.equal(typeof login.body.token, "string");

      const history = await requestJson(
        baseUrl,
        "/sessions/history?include_previews=0",
        { token: login.body.token }
      );
      assert.equal(history.status, 200, JSON.stringify(history.body));
      assert.equal(history.body.sessions.length, 100);
      assert.equal(history.body.sessions[0].session_id, sessionId(101));
      assert.equal(history.body.sessions[1].session_id, sessionId(50));
      assert.equal(
        new Set(history.body.sessions.map((record) => record.session_id)).size,
        100
      );
      assert.equal(
        history.body.sessions.some((record) =>
          Object.hasOwn(record, "last_message_preview")
        ),
        false
      );
    } finally {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", resolve);
        setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5_000).unref();
      });
      if (child.exitCode && child.exitCode !== 0) {
        throw new Error(`P199 test Host failed:\n${logs.join("")}`);
      }
    }
  }
);

test.after(() => {
  rmSync(testRoot, { recursive: true, force: true });
});

const retained = JSON.parse(
  readFileSync(hostStoragePath(configDir, "session-history.json"), "utf8")
);
console.log(
  JSON.stringify({
    retained_count: retained.length,
    retained_newest_id: retained[0]?.session_id,
    retention_pruned_ids: [sessionId(0)],
    explicitly_deleted_ids: [sessionId(99)],
  })
);
