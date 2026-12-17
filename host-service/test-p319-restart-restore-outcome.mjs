import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesiredOpenSessionStateOwner } from "./desired-open-session-state.mjs";
import { SessionManager } from "./session-manager.mjs";

// P319 regression from the RCA's restart_repro.mjs: the real SessionManager with the debug-fixture provider.
// The Sessions page (server.mjs buildCanonicalSessionCollectionRows) and GET /sessions both hide a live
// Session whose desired-open restore outcome is "failed"; these helpers apply exactly those two filters.
const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
assert.ok(serverSource.includes('.filter((entry) => entry.state === "failed")'), "Sessions page failed filter");
assert.ok(serverSource.includes('sessionManager.getDesiredOpenRestoreOutcome(sessionId)?.state !==\n          "failed"'), "GET /sessions failed filter");

const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

function harness(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p319-restart-")));
  const configDir = join(root, "config");
  const agent = join(root, "agent");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agent, { recursive: true });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: new DesiredOpenSessionStateOwner({ configDir, stackName: "p319-scratch-stack" }),
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true, wrote: false }) },
  });
  const failures = [];
  const mark = manager.markDesiredOpenRestoreFailure.bind(manager);
  manager.markDesiredOpenRestoreFailure = (sessionId, details) => {
    failures.push({ sessionId, reason: details?.reason });
    return mark(sessionId, details);
  };
  t.after(async () => {
    manager.stopAll();
    await settle(300);
    rmSync(root, { recursive: true, force: true });
  });
  const start = async (sessionId, extra = {}) => {
    const session = manager.start({ sessionId, sessionName: `P319 ${sessionId}`, agentId: "p319-agent", cwd: agent, provider: "debug-fixture", model: "0.5s", ...extra });
    if (typeof session.waitUntilReady === "function") await session.waitUntilReady();
    await settle();
    return session;
  };
  const views = (sessionId) => {
    const failedIds = new Set(manager.getDesiredOpenRestoreStatus().sessions.filter((entry) => entry.state === "failed").map((entry) => entry.session_id));
    return {
      outcome: manager.getDesiredOpenRestoreOutcome(sessionId)?.state ?? null,
      sessionsPageLive: manager.list().some((s) => (s.id || s.sessionId) === sessionId) && !failedIds.has(sessionId),
      sessionsPageRestoreFailedRow: failedIds.has(sessionId),
      getSessionsIncludes: manager.list()
        .filter((s) => manager.getDesiredOpenRestoreOutcome(s.id || s.sessionId)?.state !== "failed")
        .some((s) => (s.id || s.sessionId) === sessionId),
      alive: manager.getSession(sessionId)?.alive === true,
    };
  };
  return { manager, failures, start, views };
}

const LIVE = { outcome: "ready", sessionsPageLive: true, sessionsPageRestoreFailedRow: false, getSessionsIncludes: true, alive: true };

// The real stop-and-replace paths: POST /session/restart → SessionManager.restartSession, with no overrides
// (Chat "…" Restart, legacy dashboard Restart, CLI sessions restart) and with Session Setup overrides.
for (const [label, overrides] of [
  ["Restart without overrides (Chat menu, dashboard, CLI)", {}],
  ["Restart with a Session Setup model change", { model: "1s" }],
  ["Restart with Session Setup reasoning-effort and permission changes", { reasoningEffort: "high", permissionMode: "bypassPermissions" }],
]) {
  test(`P319 ${label} keeps the live Session live and never records failed`, async (t) => {
    const h = harness(t);
    const session = await h.start("p319-live");
    assert.deepEqual(h.views(session.id), LIVE, "before restart");
    const restarted = await h.manager.restartSession(session.id, overrides);
    await settle();
    assert.equal(restarted.id, session.id, "same Session id");
    assert.notEqual(restarted, session, "a new runtime object replaced the old one");
    assert.deepEqual(h.views(session.id), LIVE, "after restart");
    assert.deepEqual(h.failures, [], "no restore failure was recorded at any point");
    if (overrides.model) assert.equal(restarted.model, overrides.model);
  });
}

test("P319 an error the replaced runtime reports while it is being stopped is not a restore failure", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-stop-error");
  const adapter = h.manager.getAdapter("debug-fixture");
  const stop = adapter.stopSession.bind(adapter);
  adapter.stopSession = (target) => {
    if (target === session) target.emit("error", new Error("provider exited before response (code=0, signal=none)"));
    return stop(target);
  };
  t.after(() => { adapter.stopSession = stop; });
  await h.manager.restartSession(session.id, {});
  await settle();
  assert.deepEqual(h.views(session.id), LIVE);
  assert.deepEqual(h.failures, []);
});

test("P319 repeated restarts stay live", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-repeat");
  for (let i = 0; i < 3; i += 1) await h.manager.restartSession(session.id, {});
  await settle();
  assert.deepEqual(h.views(session.id), LIVE);
  assert.deepEqual(h.failures, []);
});

test("P319 a replacement that cannot start still records failed and shows Restore failed", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-start-fails");
  const original = h.manager.start.bind(h.manager);
  h.manager.start = () => { throw new Error("replacement provider unavailable"); };
  await assert.rejects(h.manager.restartSession(session.id, {}), /replacement provider unavailable/);
  h.manager.start = original;
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "failed");
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.reason, "provider_runtime_restore_failed");
  assert.equal(h.views(session.id).sessionsPageRestoreFailedRow, true);
});

test("P319 a replacement that never becomes ready records failed", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-not-ready");
  const original = h.manager.start.bind(h.manager);
  h.manager.start = (options) => {
    const replacement = original(options);
    replacement.waitUntilReady = () => Promise.reject(new Error("replacement readiness timed out"));
    return replacement;
  };
  await assert.rejects(h.manager.restartSession(session.id, {}), /readiness timed out/);
  h.manager.start = original;
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "failed");
});

test("P524 a runtime exit after normal readiness is stopped, not restore failed", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-crash");
  const adapter = h.manager.getAdapter("debug-fixture");
  adapter.killSession(session);
  await settle(400);
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "ready");
  assert.equal(h.views(session.id).sessionsPageRestoreFailedRow, false);
  assert.deepEqual(h.failures, []);
});

test("P524 a replacement runtime that became ready and later exits is not restore failed", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-replacement-crash");
  const restarted = await h.manager.restartSession(session.id, {});
  await settle();
  h.manager.getAdapter("debug-fixture").killSession(restarted);
  await settle(400);
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "ready");
  assert.equal(h.views(session.id).sessionsPageRestoreFailedRow, false);
});

test("P319 ordinary Stop is unchanged: the outcome is removed and nothing is recorded failed", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-stop");
  await h.manager.stopSession(session.id);
  await settle();
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id), null);
  assert.equal(h.manager.getSession(session.id) ?? null, null);
});

test("P524 Host shutdown after readiness is not reported as restore failed", async (t) => {
  const h = harness(t);
  const session = await h.start("p319-stopall");
  h.manager.stopAll();
  await settle(400);
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "ready");
  assert.equal(h.views(session.id).sessionsPageRestoreFailedRow, false);
});
