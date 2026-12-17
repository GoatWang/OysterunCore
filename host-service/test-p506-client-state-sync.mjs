import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P506 round 2 (proposal 20261110_7 "第 2 輪實作範圍"): Host side of the client
// state sync fixes. G4: a Host password change ends every chat (facade) token
// and the chat requests still open on them. G5: an Agent runtime that exits by
// itself is published to the Sessions list. G7: a Loop edit changes only the
// fields it sends; settings changes are announced on the Sessions list stream.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p506-"));
after(() => rmSync(root, { recursive: true, force: true }));
for (const key of Object.keys(process.env)) if (key.startsWith("OYSTERUN_")) delete process.env[key];
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix", "homeserver.db");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR, "config.json"), JSON.stringify({ port: 39506 }));

const {
  authenticateRouteCMatrixFacadeRequest,
  issueRouteCMatrixFacadeCredential,
  revokeAllRouteCMatrixFacadeTokens,
} = await import("./matrix-credential-issuer.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { SessionLoopDefinitionService, SessionLoopDefinitionStore, SessionLoopLifecycleStore } = await import(
  "./session-loop-definitions.mjs"
);

const serverSource = readFileSync(join(here, "server.mjs"), "utf8");
const claims = { _dashboardAuth: true, user_id: "dashboard-admin" };
const binding = (id) => ({
  host_session_id: id,
  host_agent_id: "p506-agent",
  matrix_room_id: `!${id}:p506.test`,
  matrix_user_id: "@human:p506.test",
});

function openRequest(token) {
  const socket = new EventEmitter();
  socket.destroyed = false;
  socket.destroy = () => {
    socket.destroyed = true;
    socket.emit("close");
  };
  const req = new EventEmitter();
  req.socket = socket;
  req.headers = { authorization: `Bearer ${token}` };
  return req;
}

test("G4: a password change revokes every chat token and ends the requests open on them", () => {
  const first = issueRouteCMatrixFacadeCredential({ binding: binding("s1"), hostOrigin: "http://p506.test", claims });
  const second = issueRouteCMatrixFacadeCredential({
    binding: binding("s2"),
    hostOrigin: "http://p506.test",
    claims,
    readOnly: true,
  });
  const longPoll = openRequest(first.accessToken);
  const finished = openRequest(second.accessToken);
  assert.equal(authenticateRouteCMatrixFacadeRequest(longPoll).ok, true);
  assert.equal(authenticateRouteCMatrixFacadeRequest(finished).ok, true);
  finished.emit("close"); // an answered request is no longer open

  const result = revokeAllRouteCMatrixFacadeTokens();
  assert.equal(result.revoked_token_count, 2);
  assert.equal(result.closed_request_count, 1, "only the still-open request is ended");
  assert.equal(longPoll.socket.destroyed, true, "the open /sync wait ends at once");
  assert.equal(finished.socket.destroyed, false);
  for (const token of [first.accessToken, second.accessToken]) {
    const auth = authenticateRouteCMatrixFacadeRequest(openRequest(token));
    assert.equal(auth.ok, false);
    assert.equal(auth.status, 401);
    assert.equal(auth.matrix_error, "M_UNKNOWN_TOKEN", "the Matrix client treats this as a logged-out token");
  }

  const fresh = issueRouteCMatrixFacadeCredential({ binding: binding("s1"), hostOrigin: "http://p506.test", claims });
  assert.equal(authenticateRouteCMatrixFacadeRequest(openRequest(fresh.accessToken)).ok, true, "signing in again issues a working token");
  assert.deepEqual(revokeAllRouteCMatrixFacadeTokens(), { revoked_token_count: 1, closed_request_count: 1 });
});

test("G4: only the password change revokes chat tokens; logout keeps other tabs (Owner 2026-11-12)", () => {
  const changePassword = serverSource.slice(
    serverSource.indexOf('path === "/auth/change-password"'),
    serverSource.indexOf('path === "/agents/catalog"')
  );
  assert.match(changePassword, /dashboardSessions\.clear\(\);\s*closeTerminalStreamsWithoutValidLogin\(\);\s*const chatRevocation = revokeAllRouteCMatrixFacadeTokens\(\);/);
  assert.equal(serverSource.match(/revokeAllRouteCMatrixFacadeTokens\(\)/g).length, 1, "no other path revokes chat tokens");
});

class FakeSession extends EventEmitter {
  constructor({ sessionId, provider, cwd, agentId }) {
    super();
    Object.assign(this, { id: sessionId, provider, cwd, agentId, alive: true, _ready: false });
    this.capabilities = { interactiveSession: true, resume: true };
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

test("G5: an Agent runtime that exits while idle reports it after it left the running list", async () => {
  const agentFolder = join(root, "agent-g5");
  mkdirSync(agentFolder, { recursive: true });
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter: new FakeAdapter("claude"), codexAdapter: new FakeAdapter("codex") });
  const exits = [];
  manager.on("sessionRuntimeExited", (event) => {
    exits.push({ ...event, stillListed: manager.list().some((s) => s.id === event.sessionId) });
  });
  const start = (sessionId) => {
    const session = manager.start({ agentId: "p506-agent", cwd: agentFolder, provider: "codex", sessionId, sessionName: sessionId });
    session.emit("event", { type: "session.ready", provider: "codex", session_id: sessionId, model: "test-model", cwd: agentFolder, toolsCount: 0 });
    return session;
  };

  const idle = start("p506-idle");
  idle.emit("exit", 1, null); // the provider process ended by itself, no turn active
  assert.deepEqual(exits, [{ sessionId: "p506-idle", agentId: "p506-agent", code: 1, stillListed: false }]);

  const replaced = start("p506-replaced");
  replaced._hostReplacingRuntime = true; // restartSession replaces it under the same id
  replaced.emit("exit", 0, null);
  assert.equal(exits.length, 1, "a runtime the Host replaces is not reported as stopped");
});

test("G5: the Host publishes the exit on the Sessions list, except during its own shutdown", () => {
  const listener = serverSource.slice(serverSource.indexOf('sessionManager.on("sessionRuntimeExited"'));
  assert.match(
    listener.slice(0, 400),
    /if \(hostShutdownInProgress \|\| !sessionId\) return;\s*sessionCollectionAdmittedSessionIds\.delete\(sessionId\);\s*commitSessionCollectionChange\(\["exit", "history"\], \[sessionId\]\);/
  );
  // P545: both signals run the one shared shutdown sequence.
  const sequence = serverSource.slice(serverSource.indexOf("async function runHostShutdownSequence("));
  const markedAt = sequence.indexOf("hostShutdownInProgress = true");
  assert.ok(markedAt >= 0 && markedAt < sequence.indexOf("sessionManager.stopAll()"),
    "the shutdown sequence marks the shutdown before stopping Sessions");
  for (const signal of ["SIGINT", "SIGTERM"]) {
    assert.match(serverSource, new RegExp(`process\\.on\\("${signal}", \\(\\) => shutdownHostOnce\\("${signal}"\\)\\);`),
      `${signal} runs the shared shutdown sequence`);
  }
});

test("G7: a Loop edit changes only the fields it sends; null clears an optional time", () => {
  const agentFolder = join(root, "agent-g7");
  const configDir = join(root, "loops-host");
  mkdirSync(agentFolder, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  const clock = () => new Date("2026-11-13T00:00:00Z");
  const service = new SessionLoopDefinitionService({
    store: new SessionLoopDefinitionStore({ clock }),
    lifecycleStore: new SessionLoopLifecycleStore({ configDir, clock }),
    clock,
  });
  const identity = { hostSessionId: "g7", agentId: "p506-agent", agentFolder };
  const id = service.createDefinitionForGui({
    ...identity,
    interval: "1h",
    prompt: "first",
    startAt: "2026-11-14T00:00:00.000Z",
    endAt: "2026-12-01T00:00:00.000Z",
    enabled: false,
  }).schedule.id;
  const row = () => service.listDefinitionsForGui(identity).find((loop) => loop.id === id);

  // Another client changed the interval; this one sends only its new prompt.
  service.updateDefinitionForGui({ ...identity, scheduleId: id, interval: "2h" });
  service.updateDefinitionForGui({ ...identity, scheduleId: id, prompt: "second" });
  assert.equal(row().interval_token, "2h");
  assert.equal(row().command_text, "second");
  assert.equal(row().start_at, "2026-11-14T00:00:00.000Z");
  assert.equal(row().end_at, "2026-12-01T00:00:00.000Z");

  service.updateDefinitionForGui({ ...identity, scheduleId: id, endAt: null });
  assert.equal(row().end_at, null, "an explicit null still clears the end time");
  assert.equal(row().start_at, "2026-11-14T00:00:00.000Z");

  const patch = serverSource.slice(serverSource.indexOf("schedulerService.updateSessionLoopScheduleForGui({"));
  assert.match(patch.slice(0, 700), /startAt: Object\.prototype\.hasOwnProperty\.call\(body, "start_at"\) \? body\.start_at : undefined/);
  assert.match(patch.slice(0, 700), /endAt: Object\.prototype\.hasOwnProperty\.call\(body, "end_at"\) \? body\.end_at : undefined/);
});

test("G7: every settings change is announced on the Sessions list stream with its scope", () => {
  const notify = serverSource.slice(serverSource.indexOf("function notifyHostSettingsChanged("));
  assert.match(notify.slice(0, 500), /notifySessionCollectionSubscribers\(\["settings_changed"\], \{\s*affected_session_ids: sessionId \? \[sessionId\] : \[\],\s*settings_scope: scope,/);
  const after = (anchor, call) => {
    const at = serverSource.indexOf(anchor);
    assert.ok(at > 0, `missing ${anchor}`);
    const next = serverSource.indexOf(call, at);
    assert.ok(next > at && next - at < 1600, `${call} follows ${anchor}`);
  };
  for (const op of ["create", "resolve", "delete", "update"]) {
    const name = op === "resolve" ? "resolveSessionLoopIncidentForGui" : `${op}SessionLoopScheduleForGui`;
    after(`schedulerService.${name}({`, 'notifyHostSettingsChanged("loops", session.id);');
  }
  for (const op of ["create", "update", "delete"]) {
    after(`schedulerService.${op}HostScheduleForDashboard({`, 'notifyHostSettingsChanged("scheduler");');
  }
  after('path === "/dev/debug-options"', 'notifyHostSettingsChanged("host_preferences");');
  after("writeConfig(updates);", 'notifyHostSettingsChanged("host_preferences");');
  after('commitSessionCollectionChange(["rename"], [renamedSession.id]);', 'notifyHostSettingsChanged("session_profile", renamedSession.id);');
  after("if (hasTagsRequest) saveSuccessfulSessionTags(session, nextTags);", 'notifyHostSettingsChanged("session_profile", session.id);');
  assert.match(serverSource, /onSessionLoopRunRecorded: \(sessionId\) => notifyHostSettingsChanged\("loops", sessionId\)/);
});
