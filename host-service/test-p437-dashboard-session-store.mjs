// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DASHBOARD_RESTART_RECOVERY_WINDOW_MS,
  DASHBOARD_SESSION_STORE_FILE,
  DashboardSessionStore,
  dashboardSessionHash,
  releaseRestartGateAndActivateDashboardSessions,
} from "./dashboard-session-store.mjs";

const fixture = () => mkdtempSync(join(tmpdir(), "p437-dashboard-session-"));
const quiet = { info() {} };

test("P437 recovery starts only after the restart gate reports Host ready", () => {
  const configDir = fixture();
  const now = 50_000;
  new DashboardSessionStore({ configDir, now: () => now, log: quiet })
    .set("ready-bound-code", { issuedAtMs: 1_000 });
  const restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
  const order = [];
  assert.equal(restarted.get("ready-bound-code"), undefined, "listen alone cannot accept it");
  releaseRestartGateAndActivateDashboardSessions({
    releaseRestartGate: () => {
      order.push("restart-status-ready");
      assert.equal(restarted.get("ready-bound-code"), undefined, "still blocked before ready");
      return { released: true };
    },
    activateRecovered: (options) => {
      order.push("recovery-window-started");
      return restarted.activateRecovered(options);
    },
    readyAtMs: now,
  });
  assert.deepEqual(order, ["restart-status-ready", "recovery-window-started"]);
  assert.ok(restarted.get("ready-bound-code"), "accepted only after ready");
});

test("P437 a failed restart-gate release cannot start recovery", () => {
  let activated = false;
  assert.throws(() => releaseRestartGateAndActivateDashboardSessions({
    releaseRestartGate: () => { throw new Error("gate release failed"); },
    activateRecovered: () => { activated = true; },
    readyAtMs: 1,
  }), /gate release failed/);
  assert.equal(activated, false);
});

test("P437 persists only login hashes in a 0600 file and restores them after readiness", () => {
  const configDir = fixture();
  let now = 1_000;
  const first = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
  first.set("secret-login-code", { issuedAtMs: now });

  const path = join(configDir, DASHBOARD_SESSION_STORE_FILE);
  const raw = readFileSync(path, "utf8");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.doesNotMatch(raw, /secret-login-code/);
  assert.match(raw, new RegExp(dashboardSessionHash("secret-login-code")));

  const restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
  assert.equal(restarted.get("secret-login-code"), undefined, "not accepted before Host readiness");
  restarted.activateRecovered({ readyAtMs: now });
  assert.equal(restarted.get("secret-login-code")?.issuedAtMs, 1_000);
});

test("P437 recovery expires ten minutes after the Host readiness clock when explicit 10m window is configured", () => {
  const configDir = fixture();
  let now = 20_000;
  new DashboardSessionStore({ configDir, now: () => now, log: quiet, restartRecoveryWindowMs: DASHBOARD_RESTART_RECOVERY_WINDOW_MS })
    .set("restart-code", { issuedAtMs: 10_000 });
  const restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet, restartRecoveryWindowMs: DASHBOARD_RESTART_RECOVERY_WINDOW_MS });
  restarted.activateRecovered({ readyAtMs: now });
  now += DASHBOARD_RESTART_RECOVERY_WINDOW_MS;
  assert.equal(
    restarted.wasRestartRecoveryExpired("restart-code"),
    true,
    "the first auth-status preflight identifies expiry before ordinary lookup"
  );
  assert.equal(restarted.get("restart-code"), undefined);
  assert.equal(
    restarted.wasRestartRecoveryExpired("restart-code"),
    true,
    "the expiry reason survives repeated checks and page reloads"
  );
  assert.equal(restarted.wasRestartRecoveryExpired("different-code"), false);
  assert.equal(restarted.wasRestartRecoveryExpired(""), false);
});

test("P848 default restart continuity keeps full 30-day sliding session valid beyond 10 minutes", () => {
  const configDir = fixture();
  let now = 20_000;
  new DashboardSessionStore({ configDir, now: () => now, log: quiet })
    .set("sliding-code", { issuedAtMs: 10_000 });
  const restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
  restarted.activateRecovered({ readyAtMs: now });
  now += DASHBOARD_RESTART_RECOVERY_WINDOW_MS + 3_600_000;
  assert.equal(restarted.wasRestartRecoveryExpired("sliding-code"), false);
  assert.equal(restarted.get("sliding-code")?.issuedAtMs, 10_000);
});

test("P437 auth-status reports restart expiry before the generic authentication 401", () => {
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const authenticateStart = source.indexOf("function authenticate(req, res)");
  const authenticateEnd = source.indexOf("function authenticateRuntimeCapabilityRequest", authenticateStart);
  const authenticateSource = source.slice(authenticateStart, authenticateEnd);
  const expiryPreflight = authenticateSource.indexOf("dashboardSessions.wasRestartRecoveryExpired");
  const genericRejection = authenticateSource.indexOf('respond(res, 401, { error: "Authentication required" })');
  assert.ok(expiryPreflight >= 0, "authenticate includes the auth-status expiry preflight");
  assert.match(authenticateSource, /presentedDashboardToken\s*&&\s*dashboardSessions\.wasRestartRecoveryExpired/);
  assert.ok(genericRejection >= 0, "authenticate retains the ordinary generic rejection");
  assert.ok(
    expiryPreflight < genericRejection,
    "the specific restart-expiry response is sent before the generic 401"
  );
});

test("P437 login, logout and password change clear a retained expiry reason", () => {
  const expiredStore = (configDir, token) => {
    let now = 1_000;
    new DashboardSessionStore({ configDir, now: () => now, log: quiet, restartRecoveryWindowMs: DASHBOARD_RESTART_RECOVERY_WINDOW_MS })
      .set(token, { issuedAtMs: 1 });
    const store = new DashboardSessionStore({ configDir, now: () => now, log: quiet, restartRecoveryWindowMs: DASHBOARD_RESTART_RECOVERY_WINDOW_MS });
    store.activateRecovered({ readyAtMs: now });
    now += DASHBOARD_RESTART_RECOVERY_WINDOW_MS;
    assert.equal(store.get(token), undefined);
    assert.equal(store.wasRestartRecoveryExpired(token), true);
    return store;
  };

  const loginDir = fixture();
  const afterLogin = expiredStore(loginDir, "login-code");
  afterLogin.set("login-code", { issuedAtMs: 2_000 });
  assert.equal(afterLogin.wasRestartRecoveryExpired("login-code"), false);

  const logoutDir = fixture();
  const afterLogout = expiredStore(logoutDir, "logout-code");
  afterLogout.delete("logout-code");
  assert.equal(afterLogout.wasRestartRecoveryExpired("logout-code"), false);

  const passwordDir = fixture();
  const afterPasswordChange = expiredStore(passwordDir, "password-code");
  afterPasswordChange.clear();
  assert.equal(afterPasswordChange.wasRestartRecoveryExpired("password-code"), false);
});

test("P437 repeated restart cannot renew an unused recovery hash when explicit 10m window is configured", () => {
  const configDir = fixture();
  let now = 5_000;
  new DashboardSessionStore({ configDir, now: () => now, log: quiet, restartRecoveryWindowMs: DASHBOARD_RESTART_RECOVERY_WINDOW_MS })
    .set("unused-code", { issuedAtMs: 1_000 });
  let restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet, restartRecoveryWindowMs: DASHBOARD_RESTART_RECOVERY_WINDOW_MS });
  restarted.activateRecovered({ readyAtMs: now });
  now += DASHBOARD_RESTART_RECOVERY_WINDOW_MS;
  restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet, restartRecoveryWindowMs: DASHBOARD_RESTART_RECOVERY_WINDOW_MS });
  assert.equal(restarted.activateRecovered({ readyAtMs: now }).count, 0);
  assert.equal(restarted.get("unused-code"), undefined);
});

test("P437 a restored active user receives a fresh window on the next restart", () => {
  const configDir = fixture();
  let now = 10_000;
  new DashboardSessionStore({ configDir, now: () => now, log: quiet })
    .set("returned-code", { issuedAtMs: 1_000 });
  let restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
  restarted.activateRecovered({ readyAtMs: now });
  assert.ok(restarted.get("returned-code"), "the user returned in the first window");
  now += DASHBOARD_RESTART_RECOVERY_WINDOW_MS;
  restarted = new DashboardSessionStore({ configDir, now: () => now, log: quiet });
  assert.equal(restarted.activateRecovered({ readyAtMs: now }).count, 1);
  assert.ok(restarted.get("returned-code"), "the active user is valid after the next restart");
});

test("P437 logout revokes the exact persisted hash and password change clears all hashes", () => {
  const configDir = fixture();
  const store = new DashboardSessionStore({ configDir, now: () => 1_000, log: quiet });
  store.set("one", { issuedAtMs: 1 });
  store.set("two", { issuedAtMs: 2 });
  assert.equal(store.delete("one"), true);
  let restarted = new DashboardSessionStore({ configDir, now: () => 2_000, log: quiet });
  restarted.activateRecovered({ readyAtMs: 2_000 });
  assert.equal(restarted.get("one"), undefined);
  assert.ok(restarted.get("two"));

  restarted.clear();
  restarted = new DashboardSessionStore({ configDir, now: () => 3_000, log: quiet });
  restarted.activateRecovered({ readyAtMs: 3_000 });
  assert.equal(restarted.get("two"), undefined);
});
