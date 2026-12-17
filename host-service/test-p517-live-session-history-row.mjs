// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P517: a live Session whose history row is missing (evicted by the 100-row
// retention window before P517) can still save tags and renames, the row is
// rebuilt from live data, and the Session shows in History after stop. The
// retention window no longer evicts live Sessions.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { hostStoragePath } from "./storage-layout.mjs";

const root = mkdtempSync(join(tmpdir(), "p517-live-history-"));
const configDir = join(root, "host");
const agentsRoot = join(root, "agents");
const folder = join(agentsRoot, "live");
mkdirSync(configDir);
mkdirSync(folder, { recursive: true });
const historyPath = hostStoragePath(configDir, "session-history.json");
const readRows = () => JSON.parse(readFileSync(historyPath, "utf8"));
const writeRows = (rows) => writeFileSync(historyPath, JSON.stringify(rows));
const oldTime = (index) => new Date(Date.UTC(2020, 0, 1, 0, 0, index)).toISOString();
const newTime = (index) => new Date(Date.UTC(2030, 0, 1, 0, 0, index)).toISOString();
const filler = (index, at) => ({
  session_id: `p517-filler-${String(index).padStart(3, "0")}`,
  session_name: `P517 filler ${index}`,
  agent_id: "filler",
  agent_folder: folder,
  runtime: "debug-fixture",
  created_at: at,
  last_active_at: at,
});

// ── Unit: retention provider and upsert in one process ───────────────────
{
  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const unitConfig = join(root, "unit");
  mkdirSync(unitConfig);
  process.env.OYSTERUN_CONFIG_DIR = unitConfig;
  try {
    const history = await import(`./session-history.mjs?p517=${Date.now()}`);
    const live = { ...filler(999, oldTime(0)), session_id: "p517-live-unit" };
    history.saveSessionRecord(live);
    for (let index = 0; index < 100; index += 1) {
      history.saveSessionRecord(filler(index, newTime(index)));
    }
    assert.equal(
      history.getSessionHistory().some((row) => row.session_id === live.session_id),
      false,
      "without a retained id the oldest row leaves the per-folder 30-row window"
    );
    history.setRetainedSessionIdsProvider(() => [live.session_id]);
    history.saveSessionRecord(live);
    history.saveSessionRecord(filler(100, newTime(100)));
    const retained = history.getSessionHistory();
    assert.equal(retained.length, 31);
    assert(retained.some((row) => row.session_id === live.session_id), "live row retained");
    assert.equal(retained.some((row) => row.session_id === "p517-filler-070"), false);

    history.deleteSessionRecord(live.session_id);
    assert.throws(
      () => history.updateSessionRecord(live.session_id, { tags: ["A"] }),
      /Session history record not found/
    );
    const restore = history.captureSessionTagsHistoryRollback();
    history.upsertSessionRecord(live.session_id, { tags: ["A"] }, () => live);
    const rebuilt = history.getSessionHistory().find((row) => row.session_id === live.session_id);
    assert.equal(rebuilt.agent_folder, live.agent_folder);
    assert.equal(rebuilt.session_name, live.session_name);
    assert.deepEqual(rebuilt.tags, ["A"]);
    restore();
    assert.equal(
      history.getSessionHistory().some((row) => row.session_id === live.session_id),
      false,
      "rollback leaves no half-created row"
    );
    assert.throws(
      () => history.upsertSessionRecord("other-id", {}, () => live),
      /record mismatch/
    );
  } finally {
    if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;
  }
}

// ── HTTP: real Host with a debug-fixture live Session ────────────────────
const port = await new Promise((resolve) => {
  const listener = createServer();
  listener.listen(0, "127.0.0.1", () => {
    const port = listener.address().port;
    listener.close(() => resolve(port));
  });
});
writeFileSync(join(configDir, "config.json"), JSON.stringify({
  port, dashboard_user: "admin", dashboard_password_hash: hashDashboardPassword("p517-test-password"),
  default_browse_path: agentsRoot, debug_fixture_provider_enabled: true,
  device_id: "p517-boundary-test", device_token: "p517-boundary-test-credential", cloud_registration_state: "registered",
}));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_")));
Object.assign(env, { HOME: root, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1" });
const logs = [];
const child = spawn(process.execPath, ["server.mjs"], { cwd: dirname(fileURLToPath(import.meta.url)), env, stdio: ["ignore", "pipe", "pipe"] });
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
const start = async (name) => {
  const started = await request("/session/start", "POST", {
    agent_id: "live", agent_folder: folder, provider: "debug-fixture", model: "0.5s", session_name: name,
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.session_id;
};
const waitForRow = async (id) => {
  const deadline = Date.now() + 10000;
  while (!readRows().some((row) => row.session_id === id)) {
    assert(Date.now() < deadline, `history row for ${id} never committed`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
// The Host owns the history file and replaces it atomically (temp file, fsync,
// rename). A test edit made while a Host write is in flight is lost to that
// rename, so edit only after the file has been quiet, and confirm it stuck.
const settledEdit = async (edit) => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let lastChange = statSync(historyPath).mtimeMs;
    const quietSince = Date.now();
    while (Date.now() - quietSince < 300) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const mtime = statSync(historyPath).mtimeMs;
      if (mtime !== lastChange) return settledEdit(edit);
      lastChange = mtime;
    }
    const next = edit(readRows());
    writeRows(next);
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (JSON.stringify(readRows()) === JSON.stringify(next)) return;
  }
  throw new Error("history file never settled for the test edit");
};
const dropRow = (id) =>
  settledEdit((rows) => {
    assert(rows.some((row) => row.session_id === id));
    return rows.filter((row) => row.session_id !== id);
  });
try {
  const deadline = Date.now() + 15000;
  while (true) {
    try { if ((await fetch(origin + "/health")).ok) break; } catch {}
    assert(Date.now() < deadline, "test server cold start timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const login = await request("/auth/login", "POST", { username: "admin", password: "p517-test-password" });
  assert.equal(login.status, 200); token = login.body.token;

  // Ordinary live Session with a row: tag save works and puts the tag in Recent.
  const other = await start("P517 other");
  await waitForRow(other);
  const ordinary = await request("/session/profile-config", "PATCH", { session_id: other, tags: ["ExistingRecent"] });
  assert.equal(ordinary.status, 200, JSON.stringify(ordinary.body));

  // Retention: an idle live Session with an old last_active_at survives 100 newer rows.
  const live = await start("P517 live");
  await waitForRow(live);
  await settledEdit((rows) => [
    ...rows.map((row) => (row.session_id === live ? { ...row, last_active_at: oldTime(0) } : row)),
    ...Array.from({ length: 100 }, (_, index) => filler(index, newTime(index))),
  ]);
  const trigger = await start("P517 trigger");
  await waitForRow(trigger);
  const afterPrune = readRows();
  assert.equal(afterPrune.length, 33);
  for (const id of [live, other, trigger]) {
    assert(afterPrune.some((row) => row.session_id === id), `live row ${id} must not be evicted`);
  }

  // Missing row (pre-P517 eviction): existing Recent tag, then a new tag.
  await dropRow(live);
  const existing = await request("/session/profile-config", "PATCH", { session_id: live, tags: ["ExistingRecent"] });
  assert.equal(existing.status, 200, JSON.stringify(existing.body));
  let row = readRows().find((entry) => entry.session_id === live);
  assert.deepEqual(row.tags, ["ExistingRecent"]);
  assert.equal(row.session_name, "P517 live");
  assert.equal(row.agent_folder, folder);
  assert.equal(row.runtime, "debug-fixture");
  assert.equal(row.agent_id, "live");

  await dropRow(live);
  const added = await request("/session/profile-config", "PATCH", { session_id: live, tags: ["ExistingRecent", "BrandNew"] });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.deepEqual(readRows().find((entry) => entry.session_id === live).tags, ["ExistingRecent", "BrandNew"]);
  const status = await request(`/session/status?session_id=${live}`);
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.deepEqual(status.body.tags, ["ExistingRecent", "BrandNew"]);

  // Rename writes the same row and also rebuilds it when missing.
  await dropRow(live);
  const renamed = await request("/session/rename", "POST", { session_id: live, session_name: "P517 renamed" });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  row = readRows().find((entry) => entry.session_id === live);
  assert.equal(row.session_name, "P517 renamed");
  assert.deepEqual(row.tags, ["ExistingRecent", "BrandNew"]);

  // Stop after the row went missing: the Session appears in History with its tags.
  // Clear synthetic year-2030 fillers first so the 2020-timestamped live row is within the folder's 30-row cap after stop.
  await settledEdit((rows) => rows.filter((row) => row.session_id !== live && !row.session_id.startsWith("p517-filler-")));
  assert.equal((await request("/session/stop", "POST", { session_id: live })).status, 200);
  const history = await request("/sessions/history");
  const stopped = history.body.sessions.find((entry) => entry.session_id === live);
  assert(stopped, "stopped Session is in History");
  assert.deepEqual(stopped.tags, ["ExistingRecent", "BrandNew"]);
  assert.equal(stopped.session_name, "P517 renamed");

  // A stopped Session still cannot be edited through the live endpoint.
  const stoppedPatch = await request("/session/profile-config", "PATCH", { session_id: live, tags: ["StoppedNew"] });
  assert.equal(stoppedPatch.status, 404, JSON.stringify(stoppedPatch.body));
  assert(!logs.join("").includes(`Session history record not found: ${live}`), logs.join(""));
  console.log("P517 PASS: retention keeps idle live rows; missing row rebuilt for existing/new tag and rename; stop lands in History; stopped edit still 404; rollback leaves no partial row");
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", resolve);
    setTimeout(() => { child.kill("SIGKILL"); }, 2000).unref();
  });
  rmSync(root, { recursive: true, force: true });
}
