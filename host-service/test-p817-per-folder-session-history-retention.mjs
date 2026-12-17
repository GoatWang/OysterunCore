// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hostStoragePath } from "./storage-layout.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p817-"));

function ts(seconds) {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
}

function makeRecord(sessionId, agentFolder, seconds, overrides = {}) {
  return {
    session_id: sessionId,
    session_name: `Session ${sessionId}`,
    agent_id: "p817-agent",
    agent_folder: agentFolder,
    runtime: "debug-fixture",
    model: "0.5s",
    created_at: ts(seconds),
    last_active_at: ts(seconds),
    ...overrides,
  };
}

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

async function requestJson(baseUrl, path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

await test("P817 unit: >100 stopped sessions in folder A do not evict folder B; per-folder cap is 30 (including symlinks)", async () => {
  const unitConfig = join(root, "unit-per-folder");
  const folderA = join(root, "agents-unit", "folder-a");
  const folderB = join(root, "agents-unit", "folder-b");
  const folderASymlink = join(root, "agents-unit", "folder-a-link");
  mkdirSync(unitConfig, { recursive: true });
  mkdirSync(folderA, { recursive: true });
  mkdirSync(folderB, { recursive: true });
  symlinkSync(folderA, folderASymlink, "dir");

  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = unitConfig;
  try {
    const history = await import(`./session-history.mjs?p817_unit1=${Date.now()}`);
    assert.equal(history.MAX_SIDEBAR_SESSION_HISTORY, 100);
    assert.equal(history.MAX_SESSION_HISTORY_PER_FOLDER, 30);
    assert.equal(history.MAX_SESSION_HISTORY_TOTAL, 1000);

    // 12 older stopped sessions in folder B.
    for (let i = 1; i <= 12; i += 1) {
      history.saveSessionRecord(makeRecord(`b-${String(i).padStart(2, "0")}`, folderB, i));
    }
    // 120 newer stopped sessions in folder A (alternating real path and symlink).
    for (let i = 1; i <= 120; i += 1) {
      const targetFolder = i % 2 === 0 ? folderASymlink : folderA;
      history.saveSessionRecord(
        makeRecord(`a-${String(i).padStart(3, "0")}`, targetFolder, 1000 + i)
      );
    }

    const retained = history.getSessionHistory();
    const folderARows = retained.filter((r) => r.session_id.startsWith("a-"));
    const folderBRows = retained.filter((r) => r.session_id.startsWith("b-"));

    assert.equal(folderARows.length, 30, "folder A is capped at 30 newest stopped sessions");
    assert.deepEqual(
      folderARows.map((r) => r.session_id),
      Array.from({ length: 30 }, (_, idx) => `a-${String(120 - idx).padStart(3, "0")}`)
    );
    assert.equal(folderBRows.length, 12, "folder B retains all 12 older stopped sessions");
    assert.deepEqual(
      folderBRows.map((r) => r.session_id),
      Array.from({ length: 12 }, (_, idx) => `b-${String(12 - idx).padStart(2, "0")}`)
    );
    assert.equal(retained.length, 42);
  } finally {
    if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;
  }
});

await test("P817 unit: Host-wide cap is 1,000 (oldest evicted first) while live sessions are never evicted", async () => {
  const unitConfig = join(root, "unit-total-cap");
  const agentsDir = join(root, "agents-total");
  mkdirSync(unitConfig, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });

  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = unitConfig;
  try {
    const history = await import(`./session-history.mjs?p817_unit2=${Date.now()}`);
    const liveFolder = join(agentsDir, "folder-00");
    mkdirSync(liveFolder, { recursive: true });
    const liveRecord = makeRecord("live-ancient", liveFolder, 1);

    // Build 40 folders * 30 stopped sessions = 1,200 stopped sessions + 1 ancient live session.
    const allRecords = [liveRecord];
    let seq = 10;
    for (let f = 0; f < 40; f += 1) {
      const folder = join(agentsDir, `folder-${String(f).padStart(2, "0")}`);
      mkdirSync(folder, { recursive: true });
      for (let s = 0; s < 30; s += 1) {
        seq += 1;
        allRecords.push(
          makeRecord(`f${String(f).padStart(2, "0")}-s${String(s).padStart(2, "0")}`, folder, seq)
        );
      }
    }

    history.setRetainedSessionIdsProvider(() => [liveRecord.session_id]);
    const pruned = history.pruneHistory(allRecords);

    assert.equal(pruned.length, 1000, "Host-wide cap keeps 1,000 total records");
    assert(
      pruned.some((r) => r.session_id === liveRecord.session_id),
      "ancient live session is never evicted by the 1,000 cap"
    );
    // Oldest stopped sessions (seq 11..211) were evicted; newest 999 stopped remain.
    const stoppedPruned = pruned.filter((r) => r.session_id !== liveRecord.session_id);
    assert.equal(stoppedPruned.length, 999);
    assert.equal(stoppedPruned[0].session_id, "f39-s29");
    assert.equal(stoppedPruned.some((r) => r.session_id === "f00-s00"), false);

    // Every folder has at most 30 stopped sessions.
    const byFolder = new Map();
    for (const row of stoppedPruned) {
      byFolder.set(row.agent_folder, (byFolder.get(row.agent_folder) || 0) + 1);
    }
    for (const [folder, count] of byFolder.entries()) {
      assert(count <= 30, `folder ${folder} has ${count} stopped rows (> 30)`);
    }
  } finally {
    if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;
  }
});

await test("P817 HTTP API: sidebar stays capped at 100 while folder history & previews return retained older folder sessions", async () => {
  const configDir = join(root, "http-config");
  const agentsRoot = join(root, "http-agents");
  const folderA = join(agentsRoot, "folder-a");
  const folderB = join(agentsRoot, "folder-b");
  const folderEmpty = join(agentsRoot, "folder-empty");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(folderA, { recursive: true });
  mkdirSync(folderB, { recursive: true });
  mkdirSync(folderEmpty, { recursive: true });

  const extraFolders = [];
  for (let i = 1; i <= 4; i += 1) {
    const dir = join(agentsRoot, `folder-c${i}`);
    mkdirSync(dir, { recursive: true });
    extraFolders.push(dir);
  }

  const password = "p817-test-password";
  const port = await reservePort();
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      port,
      dashboard_user: "admin",
      dashboard_password_hash: hashDashboardPassword(password),
      default_browse_path: agentsRoot,
      debug_fixture_provider_enabled: true,
      device_id: "p817-boundary-test",
      device_token: "p817-boundary-test-credential",
      cloud_registration_state: "registered",
    })
  );

  // Seed session-history.json:
  // - Folder B: 5 older stopped sessions (ts 1..5) — outside global top 100!
  // - Folder C1..C4: 25 newer stopped sessions each = 100 newer stopped sessions (ts 101..200)
  // - Folder A: 40 newest stopped sessions (ts 301..340) -> Host retains 30 newest for Folder A
  const seeded = [];
  for (let i = 1; i <= 5; i += 1) {
    seeded.push(makeRecord(`b-stopped-${i}`, folderB, i, { agent_id: "agent-b" }));
  }
  let seq = 100;
  for (let c = 0; c < extraFolders.length; c += 1) {
    for (let i = 1; i <= 25; i += 1) {
      seq += 1;
      seeded.push(
        makeRecord(`c${c + 1}-stopped-${String(i).padStart(2, "0")}`, extraFolders[c], seq, {
          agent_id: `agent-c${c + 1}`,
        })
      );
    }
  }
  for (let i = 1; i <= 40; i += 1) {
    seeded.push(
      makeRecord(`a-stopped-${String(i).padStart(2, "0")}`, folderA, 300 + i, {
        agent_id: "agent-a",
      })
    );
  }

  const historyPath = hostStoragePath(configDir, "session-history.json");
  mkdirSync(dirname(historyPath), { recursive: true });
  writeFileSync(historyPath, JSON.stringify(seeded, null, 2));

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))
  );
  Object.assign(env, {
    HOME: root,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.json"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: join(__dirname, ".."),
  });

  const logs = [];
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitFor("P817 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
    const login = await requestJson(baseUrl, "/auth/login", {
      method: "POST",
      body: { username: "admin", password },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const token = login.body.token;

    // Start 1 live session in Folder B (triggers pruneHistory & proves live session is excluded from folder stopped history).
    const started = await requestJson(baseUrl, "/session/start", {
      method: "POST",
      token,
      body: {
        agent_id: "agent-b",
        agent_folder: folderB,
        provider: "debug-fixture",
        model: "0.5s",
        session_name: "Folder B Live Session",
      },
    });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const liveSessionId = started.body.session_id;

    // 1. Sidebar GET /sessions/history?include_previews=0 stays capped at 100 stopped sessions
    //    and does NOT contain Folder B's 5 older stopped sessions.
    const sidebarHistory = await requestJson(
      baseUrl,
      "/sessions/history?include_previews=0",
      { token }
    );
    assert.equal(sidebarHistory.status, 200, JSON.stringify(sidebarHistory.body));
    const sidebarStopped = sidebarHistory.body.sessions.filter(
      (s) => s.session_id !== liveSessionId
    );
    assert.equal(sidebarStopped.length, 100, "sidebar stopped list stays capped at 100");
    assert.equal(
      sidebarStopped.some((s) => s.session_id.startsWith("b-stopped-")),
      false,
      "Folder B's older stopped sessions are outside the global top 100 sidebar list"
    );

    // 2. Collection running view reports stopped_count capped at 100 for the sidebar header.
    const runningCollection = await requestJson(
      baseUrl,
      "/sessions/collection?view=running",
      { token }
    );
    assert.equal(runningCollection.status, 200);
    assert.equal(runningCollection.body.stopped_count, 100);

    // 3. Folder-specific query for Folder B returns all 5 retained stopped sessions (excluding live session).
    const folderBHistory = await requestJson(
      baseUrl,
      `/sessions/history?folder=${encodeURIComponent(folderB)}&include_previews=0`,
      { token }
    );
    assert.equal(folderBHistory.status, 200, JSON.stringify(folderBHistory.body));
    assert.equal(folderBHistory.body.folder_real_path, realpathSync(folderB));
    assert.equal(folderBHistory.body.limit, 30);
    assert.deepEqual(
      folderBHistory.body.sessions.map((s) => s.session_id),
      ["b-stopped-5", "b-stopped-4", "b-stopped-3", "b-stopped-2", "b-stopped-1"]
    );
    assert.equal(
      folderBHistory.body.sessions.some((s) => s.session_id === liveSessionId),
      false,
      "live session is excluded from folder stopped history"
    );

    // 4. Folder-specific query for Folder A returns exactly 30 newest stopped sessions.
    const folderAHistory = await requestJson(
      baseUrl,
      `/sessions/history?folder=${encodeURIComponent(folderA)}&include_previews=0`,
      { token }
    );
    assert.equal(folderAHistory.status, 200, JSON.stringify(folderAHistory.body));
    assert.equal(folderAHistory.body.sessions.length, 30);
    assert.equal(folderAHistory.body.sessions[0].session_id, "a-stopped-40");
    assert.equal(folderAHistory.body.sessions[29].session_id, "a-stopped-11");

    // 5. Folder with zero history returns empty sessions array.
    const emptyHistory = await requestJson(
      baseUrl,
      `/sessions/history?folder=${encodeURIComponent(folderEmpty)}&include_previews=0`,
      { token }
    );
    assert.equal(emptyHistory.status, 200);
    assert.deepEqual(emptyHistory.body.sessions, []);

    // 6. Empty folder parameter returns 400.
    const badFolder = await requestJson(baseUrl, "/sessions/history?folder=", { token });
    assert.equal(badFolder.status, 400);
    assert.equal(badFolder.body.code, "invalid_folder_path");

    // 7. Folder-scoped previews only decorate Folder B's 5 stopped sessions.
    const folderBPreviews = await requestJson(
      baseUrl,
      `/sessions/previews?folder=${encodeURIComponent(folderB)}`,
      { token }
    );
    assert.equal(folderBPreviews.status, 200, JSON.stringify(folderBPreviews.body));
    assert.equal(folderBPreviews.body.session_count, 5);

    // 8. /sessions/collection?view=all still includes Folder B's older stopped sessions
    //    so SessionSetupSurface Resume & Duplicate source_session_id lookup succeeds.
    const allCollection = await requestJson(
      baseUrl,
      "/sessions/collection?view=all",
      { token }
    );
    assert.equal(allCollection.status, 200);
    assert(
      allCollection.body.rows.some((r) => r.session_id === "b-stopped-1" && r.kind === "history"),
      "Resume/Duplicate source lookup finds retained folder history outside sidebar top 100"
    );

    // Verify persisted session-history.json was pruned to 30 (A) + 100 (C1..C4) + 5 (B) + 1 (live) = 136.
    const persisted = JSON.parse(readFileSync(historyPath, "utf8"));
    assert.equal(persisted.length, 136);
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
      throw new Error(`P817 test Host failed:\n${logs.join("")}`);
    }
  }
});

test.after(() => {
  rmSync(root, { recursive: true, force: true });
});
