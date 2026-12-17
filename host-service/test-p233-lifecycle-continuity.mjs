// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTINUITY_STATES, advanceContinuity, assertConfirmedUpdateTarget,
  assertContinuityFinalizable, prepareContinuity, qualifyContinuityHost,
  qualifyContinuitySessions, qualifyContinuityTunnel, readContinuity,
  recordContinuityRecovery, recordContinuityRestartAttempt,
  assertFreshContinuitySnapshot, bindFreshContinuityBaseline, continuityDigest,
} from "./lifecycle-continuity.mjs";
import { projectContinuityOperation } from "./lifecycle-continuity-projection.mjs";

const host = {
  pid: 100, version: "1.5.7", node_version: "v22.23.2", runtime_identity_digest: "runtime",
  device_id: "task-device", config_dir: "/task/host", browser_root: "/task/agents",
  host_folder: "/task/host", port: 49433, stack: "p233_rehearsal",
  connection_mode: "cloud",
  managed_endpoint: "https://task.example", direct_host_url: "http://127.0.0.1:49433",
  service_definition_sha256: "source-definition",
};
const session = {
  session_id: "session-one", provider: "codex", provider_resume_id: "resume-one",
  provider_thread_id: "resume-one", agent_id: "task-agent", agent_folder: "/task/agents/one",
  matrix_binding_host_session_id: "session-one", matrix_room_id: "!session-one:task",
  adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
  alive: true, ready: true, history_anchors: [{ event_id: "$committed", sha256: "event-hash" }],
};
const restore = { restored: [{ session_id: session.session_id, restored_as_runtime: true, prompt_replay: false }], failed: [], skipped: [] };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p233-unit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "continuity.json");
  const retained = join(root, "retained-package");
  writeFileSync(retained, "source package");
  prepareContinuity({ path, operationId: "test-operation", source: { version: "1.5.7", runtime_identity_digest: "runtime" },
    target: { version: "1.6.0-beta.23301", runtime_identity_digest: "runtime" },
    baseline: { host, sessions: [session], captured_at: new Date().toISOString() }, operationRoot: root });
  return { root, path, retained, id: "test-operation" };
}

test("every precommit interruption retains assets and refuses finalize", (t) => {
  for (const boundary of CONTINUITY_STATES.slice(0, -2)) {
    const f = fixture(t);
    for (const state of CONTINUITY_STATES.slice(1, CONTINUITY_STATES.indexOf(boundary) + 1)) {
      advanceContinuity(f.path, f.id, state, { passed: true });
    }
    // Reopen from disk as a different process would after interruption.
    assert.equal(readContinuity(f.path, f.id).state, boundary);
    assert.throws(() => assertContinuityFinalizable(f.path, f.id), /COMMITTED/);
    assert.equal(readFileSync(f.retained, "utf8"), "source package");
  }
});

test("cannot skip qualification, commit early, bind a different operation, or restart terminal work", (t) => {
  const f = fixture(t);
  assert.throws(() => advanceContinuity(f.path, f.id, "COMMITTED"), /Cannot advance/);
  assert.throws(() => readContinuity(f.path, "wrong-operation"), /different operation/);
  for (const state of CONTINUITY_STATES.slice(1, -1)) {
    if (state.endsWith("_QUALIFIED")) assert.throws(() => advanceContinuity(f.path, f.id, state, {}), /positive proof/);
    advanceContinuity(f.path, f.id, state, { passed: true });
  }
  assert.equal(assertContinuityFinalizable(f.path, f.id).state, "COMMITTED");
  assert.throws(() => recordContinuityRestartAttempt(f.path, f.id), /terminal/);
  advanceContinuity(f.path, f.id, "CLEANED");
  assert.equal(readContinuity(f.path, f.id).transitions.length, 8);
  assert.equal(advanceContinuity(f.path, f.id, "CLEANED").transitions.length, 8);
});

test("late failure cannot overwrite first cause or imply healthy rollback", (t) => {
  const f = fixture(t);
  recordContinuityRestartAttempt(f.path, f.id);
  for (const state of ["PACKAGE_SWITCHED", "SERVICE_RESTARTED", "HOST_QUALIFIED", "SESSIONS_QUALIFIED"]) {
    advanceContinuity(f.path, f.id, state, { passed: true });
  }
  recordContinuityRecovery(f.path, f.id, new Error("managed tunnel failed"));
  assert.equal(readContinuity(f.path, f.id).state, "RECOVERY_REQUIRED");
  assert.equal(existsSync(f.retained), true);
  recordContinuityRecovery(f.path, f.id, new Error("later recovery failure"), {
    host: { passed: true }, sessions: { passed: false }, tunnel: { passed: true },
  });
  assert.equal(readContinuity(f.path, f.id).first_failure.message, "managed tunnel failed");
  assert.equal(readContinuity(f.path, f.id).state, "RECOVERY_REQUIRED");
  recordContinuityRecovery(f.path, f.id, new Error("retry"), {
    host: { passed: true }, sessions: { passed: true }, tunnel: { passed: true },
  });
  assert.equal(readContinuity(f.path, f.id).state, "ROLLED_BACK_HEALTHY");
  assert.throws(() => assertContinuityFinalizable(f.path, f.id), /COMMITTED/);
});

test("consumed envelope is insufficient; missing, skipped, wrong resume, dead runtime and lost history fail", () => {
  assert.throws(() => qualifyContinuitySessions([session], [session], { state: "consumed" }), /restore result/);
  assert.throws(() => qualifyContinuitySessions([session], [], restore), { code: "p233_roster_changed" });
  assert.throws(() => qualifyContinuitySessions([session], [session], { ...restore, skipped: [{ session_id: session.session_id }] }), /unresolved/);
  for (const patch of [{ agent_folder: "/another" }, { ready: false }, { alive: false }, { history_anchors: [] }]) {
    assert.throws(() => qualifyContinuitySessions([session], [{ ...session, ...patch }], restore));
  }
  // P659 (C25): a provider-rewritten resume/thread id is evidence, not a failure.
  for (const patch of [{ provider_resume_id: "new-thread" }, { provider_thread_id: "new-thread" }]) {
    assert.equal(qualifyContinuitySessions([session], [{ ...session, ...patch }], restore).passed, true);
  }
  assert.equal(qualifyContinuitySessions([session], [session], restore).passed, true);
  const added = { ...session, session_id: "second-current-session" };
  assert.throws(() => qualifyContinuitySessions([session, added], [session], restore), { code: "p233_roster_changed" });
  assert.throws(() => qualifyContinuitySessions([session], [session, added], restore), { code: "p233_roster_changed" });
});

test("Host-session resume identities qualify without inventing provider resume ids", () => {
  const hostSession = {
    ...session,
    provider: "debug-fixture",
    provider_resume_id: null,
    provider_thread_id: session.session_id,
    resume_identity_kind: "host_session",
    adapter_resume_identity_kind: "host_session",
  };
  const hostRestore = {
    restored: [
      {
        session_id: hostSession.session_id,
        restored_as_runtime: true,
        prompt_replay: false,
      },
    ],
    failed: [],
    skipped: [],
  };
  assert.equal(
    qualifyContinuitySessions([hostSession], [hostSession], hostRestore).passed,
    true
  );
  // P659 (C25): the resume identity kind is provider evidence, not a gate.
  assert.equal(
    qualifyContinuitySessions(
      [hostSession],
      [{ ...hostSession, resume_identity_kind: "provider" }],
      hostRestore
    ).passed,
    true
  );
});

test("Host health alone does not qualify identity, runtime, definition or managed path", () => {
  const target = { ...host, pid: 101, version: "1.6.0-beta.23301", service_definition_sha256: "target-definition" };
  const contract = { version: target.version, runtimeIdentityDigest: "runtime", definitionDigest: "target-definition" };
  assert.equal(qualifyContinuityHost(host, target, contract).passed, true);
  for (const patch of [{ pid: 100 }, { device_id: "replacement" }, { port: 49434 }, { managed_endpoint: "https://other-host.example" }, { node_version: "v25.0.0" }, { service_definition_sha256: "source-definition" }]) {
    assert.throws(() => qualifyContinuityHost(host, { ...target, ...patch }, contract));
  }
  // P296: retired connection_mode / Direct URL fields in an old receipt are
  // not compared against a target that no longer reports them.
  const legacyBaseline = { ...host, connection_mode: "direct", direct_host_url: "http://192.168.1.20:49433" };
  assert.equal(qualifyContinuityHost(legacyBaseline, target, contract).passed, true);
  const route = { origin: "https://task.example", device_id: "task-device", operation_id: "test-operation" };
  assert.throws(() => qualifyContinuityTunnel(route, { ...route, http_status: 200 }), /authenticated/);
  assert.throws(() => qualifyContinuityTunnel(route, { ...route, authenticated: true, http_status: 200, origin: "http://127.0.0.1:49433" }), /identity/);
  assert.equal(qualifyContinuityTunnel(route, { ...route, authenticated: true, http_status: 200 }).passed, true);
});

test("server rejects omitted or stale confirmation, same version and downgrade for both channels", () => {
  const request = { currentVersion: "1.6.0-beta.2", targetVersion: "1.6.0-beta.3", expectedCurrentVersion: "1.6.0-beta.2", expectedTargetVersion: "1.6.0-beta.3", source: "host_preferences" };
  assert.doesNotThrow(() => assertConfirmedUpdateTarget(request));
  assert.throws(() => assertConfirmedUpdateTarget({ ...request, expectedTargetVersion: null }), /confirmed update changed/);
  assert.throws(() => assertConfirmedUpdateTarget({ ...request, targetVersion: "1.6.0-beta.4" }), /confirmed update changed/);
  assert.throws(() => assertConfirmedUpdateTarget({ ...request, currentVersion: "1.6.0-beta.3" }), /confirmed update changed/);
  for (const targetVersion of ["1.6.0-beta.2", "1.5.7", "invalid"]) {
    assert.throws(() => assertConfirmedUpdateTarget({ ...request, targetVersion, expectedTargetVersion: targetVersion }), /No newer/);
    assert.throws(() => assertConfirmedUpdateTarget({ ...request, targetVersion, source: "terminal" }), /No newer/);
  }
});

test("fresh admission binds every current Session and recovery cannot replace a bound snapshot", (t) => {
  const f = fixture(t);
  const second = { ...session, session_id: "session-added-during-install", provider_resume_id: "second-resume", provider_thread_id: "second-resume",
    matrix_binding_host_session_id: "session-added-during-install", matrix_room_id: "!second:task" };
  const baseline = { host, sessions: [session, second], captured_at: new Date().toISOString() };
  const saved = { state: "prepared", restart_id: "fresh", runtime_snapshot: {
    sessions: baseline.sessions.map((row) => ({ ...row, alive_before_restart: true, ready_before_restart: true })),
  } };
  assertFreshContinuitySnapshot(baseline, "fresh", saved);
  assert.throws(() => assertFreshContinuitySnapshot(baseline, "fresh", { ...saved,
    runtime_snapshot: { sessions: saved.runtime_snapshot.sessions.slice(0, 1) } }), { code: "p233_roster_changed" });
  const originalDigest = readContinuity(f.path, f.id).baseline_digest;
  recordContinuityRecovery(f.path, f.id, new Error("provider still booting before first handoff"));
  const bound = bindFreshContinuityBaseline(f.path, f.id, baseline, "fresh", saved);
  assert.equal(bound.initial_baseline_digest, originalDigest);
  assert.equal(bound.baseline_digest, continuityDigest(baseline));
  assert.throws(() => bindFreshContinuityBaseline(f.path, f.id, baseline, "replacement", { ...saved, restart_id: "replacement" }), { code: "p233_fresh_roster_boundary" });
});

test("primary receipt repairs a lost terminal UI write and preserves first-cause restart truth", (t) => {
  const f = fixture(t);
  const stale = { operation_id: f.id, status: "restart_runner_started", running: true, restart_attempted: false };
  const failure = recordContinuityRecovery(f.path, f.id, new Error("preflight failed before any stop"));
  assert.equal(failure.first_failure.restart_attempted, false);
  recordContinuityRestartAttempt(f.path, f.id);
  const healthy = recordContinuityRecovery(f.path, f.id, new Error("later recovery"), {
    host: { passed: true }, sessions: { passed: true }, tunnel: { passed: true },
  });
  const projected = projectContinuityOperation(stale, healthy);
  assert.equal(projected.status, "rolled_back");
  assert.equal(projected.running, false);
  assert.equal(projected.restart_attempted, true);
  assert.equal(projected.root_failure.restart_attempted, false);
  assert.equal(projected.operation_cleanup_completed, false);
  assert.equal(projectContinuityOperation(stale, { ...healthy, operation_id: "another" }), stale);
});
