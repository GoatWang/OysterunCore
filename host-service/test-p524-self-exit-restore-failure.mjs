import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesiredOpenSessionStateOwner } from "./desired-open-session-state.mjs";
import { SessionManager } from "./session-manager.mjs";

const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

function harness(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p524-self-exit-")));
  const configDir = join(root, "config");
  const agentFolder = join(root, "agent");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentFolder, { recursive: true });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: new DesiredOpenSessionStateOwner({
      configDir,
      stackName: "p524-scratch-stack",
    }),
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
  t.after(async () => {
    manager.stopAll();
    await settle(300);
    rmSync(root, { recursive: true, force: true });
  });
  const start = async (sessionId) => {
    const session = manager.start({
      sessionId,
      sessionName: `P524 ${sessionId}`,
      agentId: `p524-${sessionId}`,
      cwd: agentFolder,
      provider: "debug-fixture",
      model: "0.5s",
    });
    await session.waitUntilReady?.();
    await settle();
    return session;
  };
  const restoreFailures = () =>
    manager
      .getDesiredOpenRestoreStatus()
      .sessions.filter((entry) => entry.state === "failed");
  return { manager, start, restoreFailures };
}

test("P524 an exit while restoring is listed under Session restore failed", async (t) => {
  const h = harness(t);
  const session = await h.start("restoring-exit");
  h.manager.desiredOpenRestoreOutcomes.set(session.id, {
    session_id: session.id,
    state: "restoring",
    reason: null,
  });
  h.manager.getAdapter("debug-fixture").killSession(session);
  await settle(400);
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "failed");
  assert.equal(
    h.manager.getDesiredOpenRestoreOutcome(session.id)?.reason,
    "provider_runtime_exited"
  );
  assert.deepEqual(
    h.restoreFailures().map((entry) => entry.session_id),
    [session.id],
    "Host Preferences reads this failed restore outcome"
  );
});

test("P524 a self-exit after normal running is stopped but not restore failed", async (t) => {
  const h = harness(t);
  const session = await h.start("ready-self-exit");
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "ready");
  h.manager.getAdapter("debug-fixture").killSession(session);
  await settle(400);
  assert.equal(h.manager.getSession(session.id) ?? null, null);
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "ready");
  assert.deepEqual(h.restoreFailures(), []);
});

test("P524 user Stop removes the desired-open outcome and is not restore failed", async (t) => {
  const h = harness(t);
  const session = await h.start("user-stop");
  await h.manager.stopSession(session.id);
  await settle();
  assert.equal(h.manager.getSession(session.id) ?? null, null);
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id), null);
  assert.deepEqual(h.restoreFailures(), []);
});
