import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveSessionStartTags } from "./session-tags.mjs";

const root = mkdtempSync(join(tmpdir(), "oysterun-p220-lifecycle-"));
const configDir = join(root, "config");
const agentFolder = join(root, "agent");
mkdirSync(configDir, { recursive: true });
mkdirSync(agentFolder, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;

class FakeSession extends EventEmitter {
  constructor({ sessionId, provider, cwd, agentId }) {
    super();
    this.id = sessionId;
    this.provider = provider;
    this.cwd = cwd;
    this.agentId = agentId;
    this.alive = true;
    this._ready = false;
    this.capabilities = { interactiveSession: true, resume: true };
    this.permissionMode = "plan";
    this.model = "test-model";
    this.toolsCount = 0;
  }
}

class FakeAdapter {
  constructor(providerId) {
    this.providerId = providerId;
    this.capabilities = { interactiveSession: true, resume: true };
  }

  startSession(options) {
    return new FakeSession({ ...options, provider: this.providerId });
  }

  stopSession(session) {
    session.alive = false;
    queueMicrotask(() => session.emit("exit", 0, null));
  }

  killSession(session) {
    this.stopSession(session);
  }

  interruptSession() {}

  supportsResume() {
    return true;
  }

  getResumeIdentityKind() {
    return "provider_metadata";
  }
}

try {
  const [{ SessionManager }, history] = await Promise.all([
    import(`./session-manager.mjs?p220=${Date.now()}`),
    import(`./session-history.mjs?p220-lifecycle=${Date.now()}`),
  ]);
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: new FakeAdapter("claude"),
    codexAdapter: new FakeAdapter("codex"),
  });
  const session = manager.start({
    agentId: "p220-agent",
    cwd: agentFolder,
    provider: "codex",
    sessionId: "p220-session",
    sessionName: "P220 Parent",
    tags: ["Research", "Parent"],
    deferTagsPersistence: true,
  });
  session.emit("event", {
    type: "session.ready",
    provider: "codex",
    session_id: session.id,
    model: "test-model",
    cwd: agentFolder,
    toolsCount: 0,
  });

  const rawBeforeSuccess = JSON.parse(
    readFileSync(history.getSessionHistoryPath(), "utf8")
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(rawBeforeSuccess[0], "tags"),
    false,
    "tags must not persist before the complete create route succeeds"
  );
  assert.deepEqual(manager.list()[0].tags, ["Research", "Parent"]);
  assert.deepEqual(manager.snapshotHostRestartState()[0].tags, [
    "Research",
    "Parent",
  ]);

  history.updateSessionRecord(session.id, { tags: session.tags });
  session.tagsPersistenceDeferred = false;
  assert.deepEqual(history.getSessionHistory()[0].tags, ["Research", "Parent"]);

  session.tags = ["Parent", "Research"];
  history.updateSessionRecord(session.id, { tags: session.tags });
  assert.deepEqual(history.getSessionHistory()[0].tags, ["Parent", "Research"]);
  assert.equal(session.alive, true, "tag reorder must not restart the runtime");

  const directAuth = {
    grant: { grant_kind: "live_session" },
    actorSession: session,
  };
  const directChildren = [{}, { tags: ["B", "A"] }, { tags: [] }].map(
    (body, index) =>
      manager.start({
        agentId: `p220-direct-${index}`,
        cwd: agentFolder,
        provider: "codex",
        sessionId: `p220-direct-${index}`,
        sessionName: `P220 Direct ${index}`,
        parentSessionId: session.id,
        tags: resolveSessionStartTags(body, directAuth),
      })
  );
  assert.deepEqual(
    directChildren.map((child) => child.tags),
    [["P220 Parent"], ["B", "A"], []]
  );
  manager.renameSession(session.id, "P220 Renamed Parent");
  assert.deepEqual(directChildren[0].tags, ["P220 Parent"]);
  const directSnapshot = manager
    .snapshotHostRestartState()
    .filter((row) => row.session_id.startsWith("p220-direct-"));
  assert.deepEqual(
    directSnapshot.map((row) => row.tags),
    [["P220 Parent"], ["B", "A"], []]
  );
  for (const child of directChildren)
    assert.deepEqual(
      history.getSessionHistory().find((row) => row.session_id === child.id)
        ?.tags,
      child.tags
    );
  manager.renameSession(session.id, "P220 Parent");

  const child = manager.start({
    agentId: "p220-child",
    cwd: agentFolder,
    provider: "codex",
    sessionId: "p220-child-session",
    sessionName: "P220 Child",
    parentSessionId: session.id,
    tags: [session.sessionName],
  });
  assert.equal(child.parentSessionId, session.id);
  assert.deepEqual(child.tags, ["P220 Parent"]);

  const resumed = manager.start({
    agentId: "p220-resumed",
    cwd: agentFolder,
    provider: "codex",
    sessionId: "p220-resumed-session",
    sessionName: "P220 Resumed",
    resumeSessionId: "provider-resume-thread",
    resume: true,
    tags: ["Resume", "Ordered"],
  });
  assert.deepEqual(resumed.tags, ["Resume", "Ordered"]);

  const restoreManager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: new FakeAdapter("claude"),
    codexAdapter: new FakeAdapter("codex"),
  });
  const restoreResult = restoreManager.restoreHostRestartState([
    {
      session_id: "p220-restored-session",
      session_name: "P220 Restored",
      agent_id: "p220-restored",
      agent_folder: agentFolder,
      provider: "codex",
      provider_resume_id: "provider-restore-thread",
      alive_before_restart: true,
      tags: ["Restore", "Stable"],
    },
  ]);
  assert.equal(restoreResult.failed.length, 0);
  assert.deepEqual(
    restoreManager
      .list()
      .find((entry) => entry.sessionId === "p220-restored-session")?.tags,
    ["Restore", "Stable"]
  );

  console.log("P220 Session tag lifecycle persistence checks passed");
} finally {
  delete process.env.OYSTERUN_CONFIG_DIR;
  rmSync(root, { recursive: true, force: true });
}
