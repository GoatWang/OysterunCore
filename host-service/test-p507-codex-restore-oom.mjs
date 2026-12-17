import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexAppServerArgs } from "./codex-app-server-command.mjs";
import { sessionHistoryStoppedReasonText } from "./cli/product-cli.mjs";
import { DesiredOpenSessionStateOwner } from "./desired-open-session-state.mjs";
import { SessionManager } from "./session-manager.mjs";
import { getSessionHistory } from "./session-history.mjs";

const SUSPECTED_OOM = "provider_runtime_exited_suspected_out_of_memory";
const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

test("P507 every Host Codex app-server path disables plugin list prefetch only", () => {
  assert.deepEqual(codexAppServerArgs(["--extra"]), [
    "app-server",
    "-c",
    "features.plugin_discovery_prefetch=false",
    "--listen",
    "stdio://",
    "--extra",
  ]);
  for (const relativePath of [
    "adapters/codex-app-server-adapter.mjs",
    "provider-startup-preflight.mjs",
    "codex-model-discovery.mjs",
    "plan-limit-readers.mjs",
  ]) {
    const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
    assert.match(source, /codexAppServerArgs\(/, `${relativePath} uses the shared override`);
  }
});

function harness(t, suffix) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p507-oom-")));
  const configDir = join(root, "config");
  const agentFolder = join(root, "agent");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentFolder, { recursive: true });
  const desired = new DesiredOpenSessionStateOwner({
    configDir,
    stackName: "p507-scratch-stack",
  });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: desired,
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
  t.after(() => {
    manager.stopAll();
    rmSync(root, { recursive: true, force: true });
  });
  const session = manager.start({
    sessionId: `p507-sigkill-${suffix}`,
    sessionName: `P507 SIGKILL-${suffix}`,
    agentId: "p507-agent",
    cwd: agentFolder,
    provider: "debug-fixture",
    model: "0.5s",
  });
  return { desired, manager, session };
}

test("P507 signal during restore persists suspected OOM in restore and Session records", async (t) => {
  const { desired, manager, session } = harness(t, "restoring");
  await session.waitUntilReady?.();
  await settle();
  manager.desiredOpenRestoreOutcomes.set(session.id, {
    session_id: session.id,
    state: "restoring",
    reason: null,
  });
  session.alive = false;
  session.emit("exit", null, "SIGKILL");
  await settle();
  manager.markDesiredOpenRestoreFailure(session.id, {
    reason: "provider_runtime_exited",
    reconciliationId: "p507-test-reconciliation",
  });
  const reconciliationFailure = {
    reason: "provider_runtime_exited",
  };
  manager.finalizeDesiredOpenRestoreFailure(session.id, reconciliationFailure);

  const outcome = manager.getDesiredOpenRestoreOutcome(session.id);
  assert.equal(outcome?.state, "failed");
  assert.equal(outcome?.reason, SUSPECTED_OOM);
  assert.equal(reconciliationFailure.reason, SUSPECTED_OOM);
  assert.equal(outcome?.exit_signal, "SIGKILL");
  const restoreRecord = desired.read().state.sessions.find(
    (entry) => entry.session_id === session.id
  );
  assert.equal(restoreRecord?.restore_failed_reason, SUSPECTED_OOM);
  assert.match(restoreRecord?.restore_failed_at || "", /^\d{4}-\d{2}-\d{2}T/);
  const historyRecord = getSessionHistory().find(
    (entry) => entry.session_id === session.id
  );
  assert.equal(historyRecord?.restore_failed_reason, SUSPECTED_OOM);
  assert.match(historyRecord?.restore_failed_at || "", /^\d{4}-\d{2}-\d{2}T/);
});

test("P507 SIGKILL before ready during restore uses suspected OOM instead of the generic startup failure", async (t) => {
  const { desired, manager, session } = harness(t, "early-restoring");
  await session.waitUntilReady?.();
  await settle();
  manager.desiredOpenRestoreOutcomes.set(session.id, {
    session_id: session.id,
    state: "restoring",
    reason: null,
  });
  session.alive = false;
  session.emit(
    "error",
    new Error("Codex app-server exited before response (code=null, signal=SIGKILL)")
  );
  await settle();

  const outcome = manager.getDesiredOpenRestoreOutcome(session.id);
  assert.equal(outcome?.state, "failed");
  assert.equal(outcome?.reason, SUSPECTED_OOM);
  assert.equal(outcome?.exit_signal, "SIGKILL");
  const restoreRecord = desired.read().state.sessions.find(
    (entry) => entry.session_id === session.id
  );
  assert.equal(restoreRecord?.restore_failed_reason, SUSPECTED_OOM);
  assert.match(restoreRecord?.restore_failed_at || "", /^\d{4}-\d{2}-\d{2}T/);
});

test("P507 signal after normal running is only a Session stopped reason", async (t) => {
  const { desired, manager, session } = harness(t, "ready");
  await session.waitUntilReady?.();
  await settle();
  assert.equal(manager.getDesiredOpenRestoreOutcome(session.id)?.state, "ready");
  session.alive = false;
  session.emit("exit", null, "SIGKILL");
  await settle();

  assert.equal(manager.getDesiredOpenRestoreOutcome(session.id)?.state, "ready");
  const restoreRecord = desired.read().state.sessions.find(
    (entry) => entry.session_id === session.id
  );
  assert.equal(restoreRecord?.restore_failed_reason ?? null, null);
  const historyRecord = getSessionHistory().find(
    (entry) => entry.session_id === session.id
  );
  assert.equal(historyRecord?.restore_failed_reason, SUSPECTED_OOM);
  assert.equal(
    sessionHistoryStoppedReasonText(historyRecord?.restore_failed_reason),
    "Provider process was killed by a signal; suspected out of memory."
  );
});
