// P336 requirement 5: a real Host process sends feed.heartbeat on each feed
// socket that uses the shared client feed (complete-message, Mail, Session
// collection): once right after its unchanged connect frame, then every 10 s.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { hostStorageArea } from "./storage-layout.mjs";
import { providerDay } from "./weekly-provider-updates.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p336-http-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const dashboardPassword = "p336-test-password";
mkdirSync(browseRoot, { recursive: true });

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p336=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p336=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  device_id: "p336-boundary-host",
  device_token: ["p336", "boundary", "credential"].join("-"),
  cloud_registration_state: "registered",
});
// A first-start weekly report would commit a Mail before the sockets connect.
const reportsDirectory = hostStorageArea(configDir, "providerUpdates");
mkdirSync(reportsDirectory, { recursive: true });
const reportDay = providerDay(new Date());
const seedDay = reportDay.due ? reportDay.date : providerDay(new Date(Date.now() - 86_400_000)).date;
writeFileSync(join(reportsDirectory, "reports.json"), JSON.stringify([{
  day: seedDay, week: seedDay, batch: "p336-daily-check", complete: true, rows: [],
}]));
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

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

async function waitFor(label, fn, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const logs = [];
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) {
  if (key.startsWith("OYSTERUN_")) delete childEnv[key];
}
Object.assign(childEnv, {
  HOME: testRoot,
  CODEX_HOME: join(testRoot, ".codex"),
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(__dirname, ".."),
});
const child = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

const FEED_INSTANCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FEEDS = [
  ["/notifications/complete-message", { type: "status", source: "matrix_committed_event", active: true }],
  ["/notifications/mail", { type: "status", source: "mail_item_committed", active: true }],
  ["/sessions/collection/stream", null],
];

try {
  await waitFor("P336 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: dashboardPassword }),
  });
  assert.equal(login.status, 200);
  const { token } = await login.json();

  const results = await Promise.all(
    FEEDS.map(
      ([pathname]) =>
        new Promise((resolve, reject) => {
          const frames = [];
          const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, {
            headers: { Cookie: `oysterun_dashboard_token=${encodeURIComponent(token)}` },
          });
          ws.onmessage = (event) => frames.push({ at: Date.now(), payload: JSON.parse(event.data) });
          ws.onerror = () => reject(new Error(`${pathname} socket error`));
          ws.onopen = () => setTimeout(() => {
            ws.close();
            resolve({ pathname, frames });
          }, 11_500);
        })
    )
  );
  for (const { pathname, frames } of results) {
    const [first, second] = frames;
    const expectedStatus = FEEDS.find(([path]) => path === pathname)[1];
    if (expectedStatus) {
      // R1027-OW5: the connect frame also names the replay cursor; nothing was committed yet, so it is at 0.
      assert.match(first.payload.feed_instance, FEED_INSTANCE_PATTERN, `${pathname} connect frame feed instance`);
      assert.deepEqual(
        first.payload,
        { ...expectedStatus, feed_instance: first.payload.feed_instance, feed_seq: 0 },
        `${pathname} connect frame unchanged`
      );
    }
    else assert.equal(first.payload.type, "sessions.collection.status", `${pathname} connect frame unchanged`);
    assert.deepEqual(second.payload, { type: "feed.heartbeat", interval_ms: 10_000 }, `${pathname} first heartbeat`);
    assert.ok(second.at - first.at < 1_000, `${pathname} first heartbeat right after connect`);
    const beats = frames.filter((frame) => frame.payload.type === "feed.heartbeat");
    assert.equal(beats.length, 2, `${pathname} heartbeats in 11.5 s: ${beats.length}`);
    const gap = beats[1].at - beats[0].at;
    assert.ok(gap >= 9_500 && gap <= 11_000, `${pathname} heartbeat interval ${gap} ms`);
  }
  console.log("P336 feed heartbeat checks PASS");
} catch (err) {
  console.error(logs.join("").slice(-4000));
  throw err;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
  rmSync(testRoot, { recursive: true, force: true });
}
