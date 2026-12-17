// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DASHBOARD_RESTART_RECOVERY_WINDOW_MS,
  DASHBOARD_SESSION_INACTIVITY_TTL_MS,
  DASHBOARD_SESSION_RENEWAL_PERSIST_INTERVAL_MS,
  DASHBOARD_SESSION_STORE_FILE,
  DashboardSessionStore,
  dashboardSessionHash,
} from "./dashboard-session-store.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const quiet = { info() {} };

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("P751 Q1=A: new dashboard tokens expire after 30 days of inactivity and slide on authenticated activity", () => {
  assert.equal(DASHBOARD_SESSION_INACTIVITY_TTL_MS, 30 * DAY_MS);
  const configDir = makeTempDir("p751-sliding-");
  try {
    let now = 1_700_000_000_000;
    const store = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
    store.set("tok-active", { issuedAtMs: now });
    store.set("tok-idle", { issuedAtMs: now });

    const initialFile = JSON.parse(readFileSync(join(configDir, DASHBOARD_SESSION_STORE_FILE), "utf8"));
    assert.equal(statSync(join(configDir, DASHBOARD_SESSION_STORE_FILE)).mode & 0o777, 0o600);
    assert.equal(initialFile.schema, "oysterun.dashboard_session_hashes.v1");
    assert.equal(initialFile.sessions.length, 2);
    assert.equal(initialFile.sessions[0].expires_at_ms, now + 30 * DAY_MS);

    // Day 15: active token is used -> slides expiry to day 45; idle token is untouched
    now += 15 * DAY_MS;
    const activeAt15 = store.get("tok-active");
    assert.ok(activeAt15, "active token valid at day 15");
    assert.equal(activeAt15.lastActiveAtMs, now);
    assert.equal(activeAt15.expiresAtMs, now + 30 * DAY_MS);

    // Passive liveness check (touch: false) does NOT slide-renew the idle token
    const idlePeek = store.get("tok-idle", { touch: false });
    assert.ok(idlePeek, "idle token still valid at day 15");
    assert.equal(idlePeek.expiresAtMs, 1_700_000_000_000 + 30 * DAY_MS);

    // Day 29 + 23h59m: idle token still valid just before 30d boundary
    now = 1_700_000_000_000 + 30 * DAY_MS - 60_000;
    assert.ok(store.get("tok-idle", { touch: false }), "idle token still valid 1m before 30d");
    assert.equal(store.hasHash(dashboardSessionHash("tok-idle")), true);

    // Day 30 exact: idle token expires; active token stays valid until day 45
    now = 1_700_000_000_000 + 30 * DAY_MS;
    assert.equal(store.hasHash(dashboardSessionHash("tok-idle")), false, "P744 hash binding ends on inactivity expiry");
    assert.equal(store.get("tok-idle"), undefined, "idle token expired at 30 days");
    assert.equal(store.wasInactivityExpired("tok-idle"), true, "inactivity expiry reason retained");
    assert.equal(store.wasRestartRecoveryExpired("tok-idle"), false, "not misclassified as restart recovery expiry");
    assert.ok(store.get("tok-active", { touch: false }), "slid active token still valid at day 30");

    // Day 45 exact: active token expires after 30 days since its day-15 activity
    now = 1_700_000_000_000 + 45 * DAY_MS;
    assert.equal(store.get("tok-active"), undefined, "slid token expires 30 days after last activity");
    assert.equal(store.wasInactivityExpired("tok-active"), true);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P751 Q1=A: sliding renewal throttles persistence writes within renewalPersistIntervalMs", () => {
  const configDir = makeTempDir("p751-throttle-");
  try {
    let now = 1_700_000_000_000;
    const store = new DashboardSessionStore({
      configDir,
      now: () => now,
      log: quiet,
      renewalPersistIntervalMs: DASHBOARD_SESSION_RENEWAL_PERSIST_INTERVAL_MS,
    });
    const storePath = join(configDir, DASHBOARD_SESSION_STORE_FILE);
    store.set("tok-throttle", { issuedAtMs: now });

    const readPersistedExpiry = () =>
      JSON.parse(readFileSync(storePath, "utf8")).sessions[0].expires_at_ms;
    const initialPersisted = readPersistedExpiry();
    assert.equal(initialPersisted, now + 30 * DAY_MS);

    // Multiple requests within 6 hours update in-memory expiry without rewriting disk
    now += 1 * HOUR_MS;
    const rec1 = store.get("tok-throttle");
    assert.equal(rec1.expiresAtMs, now + 30 * DAY_MS);
    assert.equal(readPersistedExpiry(), initialPersisted, "disk not rewritten after 1h");

    now += 4 * HOUR_MS; // total 5h < 6h
    const rec2 = store.get("tok-throttle");
    assert.equal(rec2.expiresAtMs, now + 30 * DAY_MS);
    assert.equal(readPersistedExpiry(), initialPersisted, "disk not rewritten after 5h");

    // At 6h (>= DASHBOARD_SESSION_RENEWAL_PERSIST_INTERVAL_MS), disk IS updated
    now += 1 * HOUR_MS; // total 6h
    const rec3 = store.get("tok-throttle");
    assert.equal(rec3.expiresAtMs, now + 30 * DAY_MS);
    assert.equal(readPersistedExpiry(), now + 30 * DAY_MS, "disk rewritten once throttle interval elapsed");
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P751 Q2=A: single-device logout revokes only that token; password change revokes all device, account, and CLI tokens", () => {
  const configDir = makeTempDir("p751-revoke-");
  try {
    let now = 1_700_000_000_000;
    const store = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
    store.set("tok-desktop", { issuedAtMs: now });
    store.set("tok-ios", { issuedAtMs: now, source: "account", userId: "user-1" });
    store.set("tok-cli", { issuedAtMs: now });

    // Single-device logout revokes ONLY tok-desktop
    assert.equal(store.delete("tok-desktop"), true);
    assert.equal(store.get("tok-desktop"), undefined);
    assert.ok(store.get("tok-ios"), "iOS account token survives desktop logout");
    assert.ok(store.get("tok-cli"), "CLI token survives desktop logout");

    // Survives Host restart with desktop still revoked and others valid
    now += 1000;
    const restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
    restarted.activateRecovered({ readyAtMs: now });
    assert.equal(restarted.get("tok-desktop"), undefined);
    assert.ok(restarted.get("tok-ios"));
    assert.ok(restarted.get("tok-cli"));

    // Password change clears ALL tokens (device + account + CLI)
    restarted.clear();
    assert.equal(restarted.get("tok-ios"), undefined);
    assert.equal(restarted.get("tok-cli"), undefined);
    const afterClear = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
    afterClear.activateRecovered({ readyAtMs: now });
    assert.equal(afterClear.get("tok-ios"), undefined);
    assert.equal(afterClear.get("tok-cli"), undefined);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P751 Q3=A: legacy non-expiring tokens receive 30-day grace on upgrade, upgrade seamlessly on use, and expire at 30d if unused", () => {
  const configDir = makeTempDir("p751-legacy-");
  try {
    const upgradeTime = 1_700_000_000_000;
    let now = upgradeTime;
    const storePath = join(configDir, DASHBOARD_SESSION_STORE_FILE);

    // Pre-P751 file: NO expires_at_ms, NO last_active_at_ms, NO legacy_grace
    writeFileSync(
      storePath,
      JSON.stringify({
        schema: "oysterun.dashboard_session_hashes.v1",
        sessions: [
          {
            hash: dashboardSessionHash("legacy-active"),
            issued_at_ms: upgradeTime - 90 * DAY_MS,
          },
          {
            hash: dashboardSessionHash("legacy-unused"),
            issued_at_ms: upgradeTime - 90 * DAY_MS,
          },
          {
            hash: dashboardSessionHash("legacy-account"),
            issued_at_ms: upgradeTime - 45 * DAY_MS,
            source: "account",
            user_id: "user-legacy",
          },
        ],
      }),
      { mode: 0o600 }
    );

    // First boot after upgrade
    let store = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
    const activated = store.activateRecovered({ readyAtMs: now });
    assert.equal(activated.count, 3, "all 3 legacy tokens survive upgrade restart");

    // 1 hour after upgrade (> P437 10-minute restart recovery window): legacy tokens are NOT kicked out!
    now += DASHBOARD_RESTART_RECOVERY_WINDOW_MS + HOUR_MS;
    assert.equal(store.hasHash(dashboardSessionHash("legacy-active")), true);
    assert.equal(store.hasHash(dashboardSessionHash("legacy-unused")), true);
    assert.equal(store.hasHash(dashboardSessionHash("legacy-account")), true);

    // Day 10: Host restarts again before legacy-unused is used -> repeated restart must NOT extend the 30d grace deadline
    now = upgradeTime + 10 * DAY_MS;
    store = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
    store.activateRecovered({ readyAtMs: now });

    // Active use of legacy-active on Day 10 seamlessly upgrades it to a normal 30-day sliding token
    const upgraded = store.get("legacy-active");
    assert.ok(upgraded, "legacy-active succeeds during 30-day grace");
    assert.equal(upgraded.legacyGrace, undefined, "legacyGrace flag cleared after upgrade");
    assert.equal(upgraded.expiresAtMs, upgradeTime + 40 * DAY_MS, "upgraded token gets fresh 30d sliding expiry");

    const diskAfterUpgrade = JSON.parse(readFileSync(storePath, "utf8"));
    const upgradedRow = diskAfterUpgrade.sessions.find((s) => s.hash === dashboardSessionHash("legacy-active"));
    const unusedRow = diskAfterUpgrade.sessions.find((s) => s.hash === dashboardSessionHash("legacy-unused"));
    assert.equal(upgradedRow.legacy_grace, undefined, "upgraded row no longer marked legacy_grace on disk");
    assert.equal(upgradedRow.expires_at_ms, upgradeTime + 40 * DAY_MS);
    assert.equal(unusedRow.legacy_grace, true, "unused legacy row retains legacy_grace until used");
    assert.equal(unusedRow.expires_at_ms, upgradeTime + 30 * DAY_MS, "repeated restart did not extend grace deadline");

    // Day 30 exact: legacy-unused expires automatically; legacy-active (upgraded on day 10) remains valid
    now = upgradeTime + 30 * DAY_MS;
    assert.equal(store.get("legacy-unused"), undefined, "unused legacy token expires after 30-day grace");
    assert.equal(store.wasInactivityExpired("legacy-unused"), true);
    assert.equal(store.wasRestartRecoveryExpired("legacy-unused"), false);
    assert.equal(store.hasHash(dashboardSessionHash("legacy-unused")), false);
    assert.ok(store.get("legacy-active", { touch: false }), "upgraded token still valid past original grace deadline");
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("P751 live Host HTTP: login returns expires_at_ms, single-device logout isolates devices, password change revokes all", async () => {
  const testRoot = makeTempDir("p751-http-");
  const configDir = join(testRoot, "config");
  const browseRoot = join(testRoot, "agents");
  mkdirSync(browseRoot, { recursive: true });
  const initialPassword = "p751-initial-password";
  const nextPassword = "p751-rotated-password";

  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig } = await import(`./config.mjs?p751=${Date.now()}`);
  const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p751=${Date.now()}`);
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(initialPassword),
    default_browse_path: browseRoot,
    device_id: "p751-http-host",
    device_token: ["p751", "http", "credential"].join("-"),
    cloud_registration_state: "registered",
    debug_fixture_provider_enabled: true,
  });
  if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

  const port = await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port: free } = s.address();
      s.close((err) => (err ? reject(err) : resolve(free)));
    });
  });
  assert.notEqual(port, 8802);
  const baseUrl = `http://127.0.0.1:${port}`;

  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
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

  const logs = [];
  const host = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  host.stdout.on("data", (c) => logs.push(c.toString()));
  host.stderr.on("data", (c) => logs.push(c.toString()));

  const requestJson = async (path, { method = "GET", token = null, body = undefined } = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  try {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if ((await fetch(`${baseUrl}/health`).catch(() => ({ ok: false }))).ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // 3 logins: browser A, mobile B, CLI C
    const beforeLoginMs = Date.now();
    const loginA = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password: initialPassword } });
    const loginB = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password: initialPassword } });
    const loginC = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password: initialPassword } });
    assert.equal(loginA.status, 200, logs.join(""));
    assert.equal(loginB.status, 200);
    assert.equal(loginC.status, 200);
    assert.ok(
      Number.isInteger(loginA.body.expires_at_ms) &&
      loginA.body.expires_at_ms >= beforeLoginMs + 29 * DAY_MS &&
      loginA.body.expires_at_ms <= Date.now() + 31 * DAY_MS,
      `login returns ~30d expires_at_ms (got ${loginA.body.expires_at_ms})`
    );

    const statusA = await requestJson("/auth/status", { token: loginA.body.token });
    assert.equal(statusA.status, 200);
    assert.equal(statusA.body.authenticated, true);
    assert.ok(Number.isInteger(statusA.body.expires_at_ms));

    // Device A logs out -> only Device A is revoked; Device B & CLI C remain authenticated
    const logoutA = await requestJson("/auth/logout", { method: "POST", token: loginA.body.token, body: {} });
    assert.equal(logoutA.status, 200);
    assert.equal((await requestJson("/auth/status", { token: loginA.body.token })).status, 401);
    assert.equal((await requestJson("/auth/status", { token: loginB.body.token })).status, 200);
    assert.equal((await requestJson("/auth/status", { token: loginC.body.token })).status, 200);

    // Device B changes password -> BOTH Device B and CLI C are immediately revoked
    const changed = await requestJson("/auth/change-password", {
      method: "POST",
      token: loginB.body.token,
      body: { old_password: initialPassword, new_password: nextPassword },
    });
    assert.equal(changed.status, 200);
    assert.equal((await requestJson("/auth/status", { token: loginB.body.token })).status, 401);
    assert.equal((await requestJson("/auth/status", { token: loginC.body.token })).status, 401);
    assert.equal(
      (await requestJson("/auth/app-handoff", { method: "POST", token: loginC.body.token, body: { target_path: "/app" } })).status,
      401
    );

    // Re-login with new password succeeds
    const relogin = await requestJson("/auth/login", { method: "POST", body: { username: "admin", password: nextPassword } });
    assert.equal(relogin.status, 200);
    assert.ok(relogin.body.token);
    assert.ok(Number.isInteger(relogin.body.expires_at_ms));
  } finally {
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
    if (host.exitCode === null) host.kill("SIGKILL");
    rmSync(testRoot, { recursive: true, force: true });
  }
});

test("P751 contract: server, CLI, web auth boundary, and Capacitor bootstrap preserve P449/P699-C/P721 compatibility", () => {
  const serverSrc = readFileSync(join(__dirname, "server.mjs"), "utf8");
  assert.match(serverSrc, /dashboard_session_inactivity_expired/);
  assert.match(serverSrc, /dashboardSessions\.wasInactivityExpired\?\./);
  assert.match(serverSrc, /getDashboardSessionRecord\(token,\s*\{\s*touch:\s*false\s*\}\)/);

  const cliSrc = readFileSync(join(__dirname, "cli/product-cli.mjs"), "utf8");
  assert.match(cliSrc, /dashboard_session_inactivity_expired/);
  assert.match(cliSrc, /oysterun auth login/);

  const bootstrapHtml = readFileSync(
    join(__dirname, "../dev/client/web-chat/capacitor-bootstrap/index.html"),
    "utf8"
  );
  assert.match(bootstrapHtml, /dashboard_session_inactivity_expired/);
  assert.match(bootstrapHtml, /Your login expired after 30 days of inactivity\. Please log in again\./);
});
