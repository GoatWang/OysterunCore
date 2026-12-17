import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P507/P524 follow-up (round 2 agent walk B-OC3): a Session the Host stops,
// kills, restarts or shuts down ends with a signal on purpose. For every
// provider that is never "suspected out of memory" and never a restore failure;
// a signal the Host did not send still is.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "p507-host-stop-")));
const configDir = join(root, "config");
const agentFolder = join(root, "agent");
mkdirSync(configDir, { recursive: true });
mkdirSync(agentFolder, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
test.after(() => rmSync(root, { recursive: true, force: true }));

const { DesiredOpenSessionStateOwner } = await import("./desired-open-session-state.mjs");
const { SessionManager } = await import("./session-manager.mjs");

const OOM = "provider_runtime_exited_suspected_out_of_memory";
const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeSession extends EventEmitter {
  constructor({ sessionId, provider, cwd, agentId }) {
    super();
    Object.assign(this, { id: sessionId, provider, cwd, agentId, alive: true, _ready: false });
    this.capabilities = { interactiveSession: true, resume: true };
    this.model = "test-model";
    this.toolsCount = 0;
  }

  // The provider process ends by a signal, as a real SIGTERM/SIGKILL does.
  endBySignal(signal) {
    if (!this.alive) return;
    this.alive = false;
    queueMicrotask(() => this.emit("exit", null, signal));
  }
}

class SignalAdapter {
  constructor(providerId) {
    this.providerId = providerId;
    this.capabilities = { interactiveSession: true, resume: true };
  }
  startSession(options) {
    return new FakeSession({ ...options, provider: this.providerId });
  }
  stopSession(session) {
    session.endBySignal("SIGTERM");
  }
  killSession(session) {
    session.endBySignal("SIGKILL");
  }
  interruptSession() {}
  supportsResume() {
    return true;
  }
  getResumeIdentityKind() {
    return "provider_metadata";
  }
}

function harness(t) {
  const stackDir = join(configDir, `stack-${Math.random().toString(36).slice(2)}`);
  mkdirSync(stackDir, { recursive: true });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: new SignalAdapter("claude"),
    codexAdapter: new SignalAdapter("codex"),
    xaiAdapter: new SignalAdapter("xai"),
    agyAdapter: new SignalAdapter("agy"),
    opencodeAdapter: new SignalAdapter("opencode"),
    desiredOpenStateOwner: new DesiredOpenSessionStateOwner({
      configDir: stackDir,
      stackName: "p507-scratch-stack",
    }),
    // Every provider command resolves (any existing executable); no provider runs.
    getCurrentConfig: () => ({
      claude_command: process.execPath,
      codex_command: process.execPath,
      grok_command: process.execPath,
      agy_command: process.execPath,
      opencode_command: process.execPath,
    }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
  t.after(() => manager.stopAll());
  const start = (provider, sessionId) => {
    const session = manager.start({
      agentId: `p507-${sessionId}`,
      cwd: agentFolder,
      provider,
      sessionId,
      sessionName: `P507 ${sessionId}`,
    });
    session.emit("event", {
      type: "session.ready",
      provider,
      session_id: sessionId,
      model: "test-model",
      cwd: agentFolder,
      toolsCount: 0,
    });
    return session;
  };
  const restoreFailures = () =>
    manager.getDesiredOpenRestoreStatus().sessions.filter((entry) => entry.state === "failed");
  return { manager, start, restoreFailures };
}

const assertNotOom = (h, session, label) => {
  assert.notEqual(session.restoreFailedReason, OOM, `${label}: no out-of-memory diagnosis`);
  assert.equal(session.restoreFailedReason ?? null, null, `${label}: no restore-failed reason`);
  assert.deepEqual(h.restoreFailures(), [], `${label}: nothing under Session restore failed`);
};

for (const provider of ["claude", "opencode", "xai", "agy", "codex"]) {
  test(`${provider}: Stop that ends by SIGTERM is not out of memory or a restore failure`, async (t) => {
    const h = harness(t);
    const session = h.start(provider, `${provider}-stop`);
    await h.manager.stopSession(session.id);
    await settle();
    assertNotOom(h, session, `${provider} Stop`);
  });
}

test("Delete/force kill (SIGKILL) and Host shutdown are intentional", async (t) => {
  const h = harness(t);
  const killed = h.start("opencode", "opencode-kill");
  await h.manager.killSession(killed.id);
  await settle();
  assertNotOom(h, killed, "kill");

  const shutdown = h.start("claude", "claude-shutdown");
  await h.manager.stopAll();
  await settle();
  assertNotOom(h, shutdown, "Host shutdown");
});

test("a signal the Host did not send is still suspected out of memory", async (t) => {
  const h = harness(t);
  const session = h.start("opencode", "opencode-oom");
  session.endBySignal("SIGKILL");
  await settle();
  assert.equal(session.restoreFailedReason, OOM);
});

test("an exit without a signal keeps the generic reason (signal none)", async (t) => {
  const h = harness(t);
  const session = h.start("claude", "claude-plain-exit");
  h.manager.desiredOpenRestoreOutcomes.set(session.id, {
    session_id: session.id,
    state: "restoring",
    reason: null,
  });
  session.alive = false;
  session.emit("exit", 1, null);
  await settle();
  assert.notEqual(session.restoreFailedReason, OOM);
  assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.reason, "provider_runtime_exited");
});

test("an intentional Stop while restoring is never out of memory", async (t) => {
  const h = harness(t);
  const session = h.start("opencode", "opencode-restoring-stop");
  h.manager.desiredOpenRestoreOutcomes.set(session.id, {
    session_id: session.id,
    state: "restoring",
    reason: null,
  });
  await h.manager.stopSession(session.id);
  await settle();
  assertNotOom(h, session, "Stop while restoring");
});
