import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = mkdtempSync(join(tmpdir(), "oysterun-p201-desired-open-"));
const configDir = join(root, "config");
const agentA = join(root, "agent-a");
const agentB = join(root, "agent-b");
mkdirSync(agentA, { recursive: true });
mkdirSync(agentB, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_STACK = "p201-test-stack";

const desiredState = await import(
  `./desired-open-session-state.mjs?p201=${Date.now()}`
);
const { SessionManager } = await import(`./session-manager.mjs?p201=${Date.now()}`);
const sessionHistory = await import(`./session-history.mjs?p201=${Date.now()}`);

function desiredRecord(overrides = {}) {
  return {
    session_id: "p201-session-a",
    session_name: "P201 A",
    agent_id: "p201-agent-a",
    agent_folder: agentA,
    provider: "debug-fixture",
    fixture_resume_generation: 0,
    runtime_capabilities: { "session:send": true },
    ...overrides,
  };
}

function owner(overrides = {}) {
  return new desiredState.DesiredOpenSessionStateOwner({
    configDir,
    stackName: "p201-test-stack",
    clock: () => new Date("2026-09-06T01:02:03.000Z"),
    ...overrides,
  });
}

function resetStore(store, records = []) {
  if (existsSync(store.path)) unlinkSync(store.path);
  for (const record of records) store.upsert(record);
}

test("P201 atomic writer fsyncs the file and parent directory around rename", () => {
  const events = [];
  const fs = {
    closeSync: (fd) => {
      events.push("close");
      return closeSync(fd);
    },
    existsSync,
    fsyncSync: (fd) => {
      events.push("fsync");
      return fsyncSync(fd);
    },
    mkdirSync,
    openSync: (path, flags, mode) => {
      events.push(["open", path, flags, mode]);
      return openSync(path, flags, mode);
    },
    readFileSync,
    renameSync: (from, to) => {
      events.push(["rename", from, to]);
      return renameSync(from, to);
    },
    unlinkSync,
    writeFileSync: (fd, data, encoding) => {
      events.push("write");
      return writeFileSync(fd, data, encoding);
    },
  };
  const atomicPath = join(root, "atomic", "desired-open-sessions.json");
  desiredState.writeDesiredOpenSessionStateAtomic(
    atomicPath,
    { version: 1 },
    { fs }
  );
  assert.deepEqual(events.slice(1, 4), ["write", "fsync", "close"]);
  assert.match(events[0][1], /desired-open-sessions\.json\.\d+\.\d+\.tmp$/);
  assert.equal(events[0][2], "wx");
  assert.equal(events[0][3], 0o600);
  assert.deepEqual(events[4], ["rename", events[0][1], atomicPath]);
  assert.deepEqual(events[5], ["open", join(root, "atomic"), "r", undefined]);
  assert.deepEqual(events.slice(6, 8), ["fsync", "close"]);
  assert.equal(readFileSync(atomicPath, "utf8"), '{\n  "version": 1\n}\n');
  assert.equal(existsSync(events[0][1]), false);
});

test("P201 atomic writer closes the parent directory when its fsync fails", () => {
  const atomicPath = join(root, "atomic-fsync-error", "desired-open-sessions.json");
  let fsyncCalls = 0;
  let parentFd = null;
  let parentClosed = false;
  const fs = {
    closeSync: (fd) => {
      if (fd === parentFd) parentClosed = true;
      return closeSync(fd);
    },
    existsSync,
    fsyncSync: (fd) => {
      fsyncCalls += 1;
      if (fd === parentFd) {
        const error = new Error("directory fsync failed");
        error.code = "EIO";
        throw error;
      }
      return fsyncSync(fd);
    },
    mkdirSync,
    openSync: (path, flags, mode) => {
      const fd = openSync(path, flags, mode);
      if (path === join(root, "atomic-fsync-error")) parentFd = fd;
      return fd;
    },
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
  };
  assert.throws(
    () => desiredState.writeDesiredOpenSessionStateAtomic(
      atomicPath,
      { version: 1 },
      { fs }
    ),
    { code: "EIO" }
  );
  assert.equal(fsyncCalls, 2);
  assert.equal(parentClosed, true);
  assert.equal(readFileSync(atomicPath, "utf8"), '{\n  "version": 1\n}\n');
});

test("P201 validates schema/version/stack and preserves corrupt state", () => {
  const store = owner();
  store.upsert(desiredRecord());
  const original = readFileSync(store.path, "utf8");
  for (const [mutation, status] of [
    [(state) => ({ ...state, schema: "wrong" }), "invalid_schema"],
    [(state) => ({ ...state, version: 2 }), "invalid_version"],
    [(state) => ({ ...state, stack_name: "other" }), "stale_stack_identity"],
  ]) {
    const state = JSON.parse(original);
    writeFileSync(store.path, `${JSON.stringify(mutation(state))}\n`);
    assert.equal(store.read().status, status);
    assert.throws(() => store.upsert(desiredRecord()), { code: status });
  }
  writeFileSync(store.path, "{not-json\n");
  assert.equal(store.read().status, "corrupt_json");
  assert.throws(() => store.remove("p201-session-a"), {
    code: "corrupt_json",
  });
  assert.equal(readFileSync(store.path, "utf8"), "{not-json\n");
  writeFileSync(store.path, original);
});

test("P201 upsert deduplicates, exact removal is isolated, and payload is allowlisted", () => {
  const store = owner();
  const forbiddenValues = [
    "PROMPT-BODY",
    "MESSAGE-BODY",
    "TERMINAL-INPUT",
    "SHELL-INPUT",
    "UPLOAD-BODY",
    "SCHEDULER-ACTION",
    "CREDENTIAL-VALUE",
    "ENV-DUMP",
    "CAPABILITY-SECRET",
  ];
  resetStore(store);
  store.upsert(
    desiredRecord({
      session_name: "P201 A original",
      prompt: forbiddenValues[0],
      message_body: forbiddenValues[1],
      terminal_input: forbiddenValues[2],
      shell_input: forbiddenValues[3],
      upload: forbiddenValues[4],
      scheduler_action: forbiddenValues[5],
      credential: forbiddenValues[6],
      environment: forbiddenValues[7],
      runtime_capabilities: {
        "session:send": true,
        capability_token: forbiddenValues[8],
      },
      workspace_policy: {
        root: agentA,
        allowedPaths: [{ path: agentA, secret: forbiddenValues[8] }],
        environment: forbiddenValues[7],
      },
    })
  );
  store.upsert(desiredRecord({ session_name: "P201 A updated" }));
  store.upsert(
    desiredRecord({
      session_id: "p201-session-b",
      session_name: "P201 B",
      agent_id: "p201-agent-b",
      agent_folder: agentB,
    })
  );
  let state = store.read().state;
  assert.equal(state.sessions.length, 2);
  assert.equal(state.sessions[0].session_name, "P201 A updated");
  const serialized = readFileSync(store.path, "utf8");
  for (const forbidden of forbiddenValues) assert.doesNotMatch(serialized, new RegExp(forbidden));
  store.remove("p201-session-a");
  state = store.read().state;
  assert.deepEqual(state.sessions.map((entry) => entry.session_id), ["p201-session-b"]);
});

test("P201 desired-open membership is independent from P199 newest-100 pruning", () => {
  const store = owner();
  resetStore(store, [desiredRecord()]);
  for (let index = 0; index < 101; index += 1) {
    sessionHistory.saveSessionRecord({
      session_id: `history-${index}`,
      session_name: `History ${index}`,
      agent_id: "history-agent",
      agent_folder: agentA,
      runtime: "codex",
      last_active_at: new Date(2026, 0, 1, 0, 0, index).toISOString(),
    });
  }
  // P817: single folder retains 30 newest stopped Sessions; desired-open membership stays independent.
  assert.equal(sessionHistory.getSessionHistory().length, 30);
  assert.deepEqual(store.read().state.sessions.map((entry) => entry.session_id), ["p201-session-a"]);
});

test("P201 SessionManager retains interruption state, removes intentional Stop, and reuses restore primitive", async () => {
  const store = owner();
  resetStore(store);
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: store,
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
  const first = manager.start({
    sessionId: "p201-live-a",
    sessionName: "P201 live A",
    agentId: "p201-agent-a",
    cwd: agentA,
    provider: "debug-fixture",
  });
  const second = manager.start({
    sessionId: "p201-live-b",
    sessionName: "P201 live B",
    agentId: "p201-agent-b",
    cwd: agentB,
    provider: "debug-fixture",
  });
  assert.deepEqual(
    new Set(store.read().state.sessions.map((entry) => entry.session_id)),
    new Set([first.id, second.id])
  );
  const firstActivity = first.lastActiveAt;
  manager.renameSession(first.id, "P201 live A renamed");
  assert.equal(first.lastActiveAt, firstActivity, "rename is not activity");
  manager.updateRuntimeCapabilities(first.id, { "session:send": false });
  manager.updateWorkspacePolicy(first.id, {
    root: agentA,
    allowedPaths: [{ path: agentA }],
    allowedPathPolicy: { disabled: false },
  });
  assert.equal(
    store.read().state.sessions.find((entry) => entry.session_id === first.id)
      .session_name,
    "P201 live A renamed"
  );
  assert.equal(
    store.read().state.sessions.find((entry) => entry.session_id === first.id)
      .workspace_policy.root,
    agentA
  );

  await manager.killSession(first.id);
  assert.equal(
    store.read().state.sessions.some((entry) => entry.session_id === first.id),
    true,
    "crash/process kill must retain desired-open membership"
  );
  const restored = manager.restoreDesiredOpenSessions();
  assert.equal(restored.restored.some((entry) => entry.session_id === first.id), true);
  assert.equal(restored.skipped.some((entry) => entry.reason === "already_live"), true);
  assert.deepEqual(manager.getSession(first.id)._outbox, []);
  assert.equal(manager.getSession(first.id).lastActiveAt, firstActivity, "restore is not activity");
  assert.equal(sessionHistory.getSessionHistory().find(row => row.session_id === first.id).last_active_at, firstActivity);
  assert.equal(restored.restored[0].prompt_replay, false);
  const idempotent = manager.restoreDesiredOpenSessions();
  assert.equal(idempotent.restored.length, 0);
  assert.equal(idempotent.skipped.every((entry) => entry.reason === "already_live"), true);

  await manager.stopSession(first.id);
  assert.deepEqual(store.read().state.sessions.map((entry) => entry.session_id), [second.id]);
  manager.stopAll();
  assert.deepEqual(store.read().state.sessions.map((entry) => entry.session_id), [second.id]);
});

test("P201 restore failure classifications are distinct and state remains intact", () => {
  const store = owner();
  resetStore(store, [
    desiredRecord({
      session_id: "missing-folder",
      session_name: "Missing folder",
      agent_folder: join(root, "absent"),
    }),
    desiredRecord({
      session_id: "missing-provider",
      session_name: "Missing provider",
      provider: "unsupported-provider",
    }),
    desiredRecord({
      session_id: "missing-resume",
      session_name: "Missing resume",
      provider: "codex",
      provider_resume_id: null,
      provider_thread_id: null,
    }),
  ]);
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: store,
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
  const result = manager.restoreDesiredOpenSessions();
  assert.deepEqual(
    new Set(result.failed.map((entry) => entry.reason)),
    new Set([
      "agent_folder_missing",
      "provider_adapter_unavailable",
      "provider_resume_metadata_missing",
    ])
  );
  assert.equal(store.read().state.sessions.length, 3);

  const wrongStackManager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: owner({ stackName: "wrong-stack" }),
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
  });
  assert.equal(
    wrongStackManager.restoreDesiredOpenSessions().failed[0].reason,
    "stale_stack_identity"
  );
});

test("P259/P361 planned restart classifies a cleaned AgentFolder failure and drops it from the restore list once", () => {
  const store = owner();
  const missingFolder = join(root, "planned-restart-cleaned-folder");
  const record = desiredRecord({
    session_id: "planned-restart-cleaned-folder",
    session_name: "Planned restart cleaned folder",
    agent_folder: missingFolder,
    provider: "codex",
    provider_resume_id: "resume-present",
    provider_thread_id: "resume-present",
    alive_before_restart: true,
    ready_before_restart: true,
  });
  resetStore(store, [record]);
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), desiredOpenStateOwner: store });

  const result = manager.restoreHostRestartState([record], {
    restartId: "p259-planned-restart",
  });

  assert.deepEqual(result.restored, []);
  assert.deepEqual(result.failed, [
    {
      session_id: record.session_id,
      agent_id: record.agent_id,
      reason: "agent_folder_missing",
    },
  ]);
  assert.equal(
    manager.getDesiredOpenRestoreOutcome(record.session_id).reason,
    "agent_folder_missing"
  );
  // P361 S2: the record leaves the restore list; this boot still reports it.
  assert.deepEqual(store.read().state.sessions, []);
  assert.equal(
    manager
      .getDesiredOpenRestoreStatus()
      .sessions.find((entry) => entry.session_id === record.session_id).reason,
    "agent_folder_missing"
  );
});

test.after(() => rmSync(root, { recursive: true, force: true }));
