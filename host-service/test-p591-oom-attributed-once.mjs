import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P591 (Verifier 1 re-check F1): a Codex app-server killed before ready reaches the early runtime-error path and then the
// exit handler. The out-of-memory check runs once for that exit, so a confirmed OOM kill stays confirmed in History, in
// the desired-open restore record and in the restore outcome (the row tag and Host Preferences agree).
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesiredOpenSessionStateOwner } from "./desired-open-session-state.mjs";
import { SessionManager } from "./session-manager.mjs";
import { getSessionHistory } from "./session-history.mjs";
import { createOomKillAttributor } from "./oom-kill-evidence.mjs";

const SUSPECTED_OOM = "provider_runtime_exited_suspected_out_of_memory";
const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

function harness(t, suffix, counter) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p591-oom-once-")));
  const configDir = join(root, "config");
  const agentFolder = join(root, "agent");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentFolder, { recursive: true });
  const desired = new DesiredOpenSessionStateOwner({ configDir, stackName: "p591-scratch-stack" });
  const calls = [];
  const linux = createOomKillAttributor({ platform: "linux", readCount: () => counter.value, refreshMs: 0 });
  const oomAttributor = { confirmSignalExit: (signal) => { calls.push(signal); return linux.confirmSignalExit(signal); } };
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: desired,
    oomAttributor,
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true, wrote: false }) },
  });
  t.after(() => {
    manager.stopAll();
    rmSync(root, { recursive: true, force: true });
  });
  const session = manager.start({
    sessionId: `p591-oom-once-${suffix}`, sessionName: `P591 OOM once-${suffix}`, agentId: "p591-agent", cwd: agentFolder,
    provider: "debug-fixture", model: "0.5s",
  });
  desired.upsert({ session_id: session.id, session_name: "P591 OOM once", agent_id: "p591-agent", agent_folder: agentFolder,
    provider: "debug-fixture" });
  return { desired, manager, session, calls };
}

async function killedWhileRestoring(t, suffix, counter, { oomKill }) {
  const h = harness(t, suffix, counter);
  await h.session.waitUntilReady?.();
  await settle();
  h.manager.desiredOpenRestoreOutcomes.set(h.session.id, { session_id: h.session.id, state: "restoring", reason: null });
  if (oomKill) counter.value += 1; // the kernel OOM killer killed the app-server
  h.session.alive = false;
  // P507 early path first (Codex rejects its pending start), then the adapter's exit event for the same process.
  h.session.emit("error", new Error("Codex app-server exited before response (code=null, signal=SIGKILL)"));
  await settle(50);
  h.session.emit("exit", null, "SIGKILL");
  await settle();
  return h;
}

const flags = ({ desired, manager, session }) => ({
  history: getSessionHistory().find((entry) => entry.session_id === session.id)?.restore_failed_oom_confirmed,
  restoreRecord: desired.read().state.sessions.find((entry) => entry.session_id === session.id)?.restore_failed_oom_confirmed,
  outcome: manager.getDesiredOpenRestoreOutcome(session.id)?.oom_confirmed,
  reason: manager.getDesiredOpenRestoreOutcome(session.id)?.reason,
});

test("a confirmed OOM kill while restoring stays confirmed after both exit paths, and is read once", async (t) => {
  const counter = { value: 0 };
  const h = await killedWhileRestoring(t, "confirmed", counter, { oomKill: true });
  assert.deepEqual(h.calls, ["SIGKILL"], "one reading for one process exit");
  assert.deepEqual(flags(h), { history: true, restoreRecord: true, outcome: true, reason: SUSPECTED_OOM });
});

test("a manual SIGKILL while restoring is suspected in every record", async (t) => {
  const counter = { value: 5 };
  const h = await killedWhileRestoring(t, "manual", counter, { oomKill: false });
  assert.deepEqual(h.calls, ["SIGKILL"]);
  assert.deepEqual(flags(h), { history: false, restoreRecord: false, outcome: false, reason: SUSPECTED_OOM });
});
