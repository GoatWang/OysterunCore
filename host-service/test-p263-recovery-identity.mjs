// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RECOVERY_IDENTITY_SCHEMA, assertFreshContinuitySnapshot, compareContinuityIdentities,
  prepareContinuity, qualifyContinuitySessions, readContinuity, recordContinuityRecovery,
  recordContinuityRosterPending,
} from "./lifecycle-continuity.mjs";

const source = {
  session_id: "host-a", provider: "codex", provider_resume_id: "provider-a",
  provider_thread_id: "provider-a", resume_identity_kind: null,
  adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
  agent_id: "agent-a", agent_folder: "/task/agents/a",
  matrix_binding_host_session_id: "host-a", matrix_room_id: "!room-a:task",
  alive: true, ready: true,
  history_anchors: [{ event_id: "$event-a", sha256: "a".repeat(64) }],
};
const target = { ...source, resume_identity_kind: "provider_metadata" };
const restore = { restored: [{ session_id: "host-a", restored_as_runtime: true, prompt_replay: false }], failed: [], skipped: [] };

function receipt(t) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p263-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "continuity.json"), operationId = "p263-unit";
  prepareContinuity({ path, operationId,
    source: { version: "1.6.0-beta.9", runtime_identity_digest: "runtime" },
    target: { version: "1.6.0-beta.10", runtime_identity_digest: "runtime" },
    baseline: { captured_at: new Date().toISOString(), host: { pid: 100, future_payload: { token: "never-retain" } },
      sessions: [{ ...source, future_payload: { token: "never-retain" } }] } });
  return { path, operationId };
}

test("legacy null mode uses the same canonical identity as provider metadata", () => {
  const result = compareContinuityIdentities([source], [target]);
  assert.equal(result.schema, RECOVERY_IDENTITY_SCHEMA);
  assert.equal(result.verdict.passed, true);
  assert.equal(result.normalized_source[0].resume_identity_kind, "provider_metadata");
  assert.equal(qualifyContinuitySessions([source], [target], restore).passed, true);
  assert.equal(compareContinuityIdentities([{ ...source, diagnostic: null }],
    [{ ...target, diagnostic: "new derived value", future_provider_payload: { token: "secret" } }]).verdict.passed, true);
});

// P659 (C25): provider-owned resume ids and the resume identity kind are
// evidence, not continuity failures; only the Oysterun-owned identity fails.
test("host_session and provider-id rules are recorded as provider evidence, not failures", () => {
  const fixture = { ...source, provider: "debug-fixture", provider_resume_id: null,
    provider_thread_id: "host-a", resume_identity_kind: "host_session",
    adapter_resume_identity_kind: "host_session" };
  assert.equal(compareContinuityIdentities([fixture], [fixture]).verdict.passed, true);
  for (const patch of [{ adapter_registered: false }, { resume_identity_kind: "provider_metadata" },
    { resume_identity_kind: "unknown" }]) {
    const result = compareContinuityIdentities([fixture], [{ ...fixture, ...patch }]);
    assert.equal(result.verdict.passed, true);
    assert.equal(result.provider_evidence.length, 1);
  }
  assert.throws(() => compareContinuityIdentities([fixture], [{ ...fixture, provider: "codex" }]),
    { code: "p233_session_provider" });
  const codexHostSession = compareContinuityIdentities([{ ...fixture, provider: "codex" }], [{ ...fixture, provider: "codex" }]);
  assert.deepEqual(codexHostSession.provider_evidence[0].notes, ["session_resume_identity_kind", "session_resume_identity_kind"]);
  const reusedHostId = compareContinuityIdentities([source], [{ ...target, provider_resume_id: "host-a" }]);
  assert.equal(reusedHostId.verdict.passed, true);
  assert.deepEqual(reusedHostId.provider_evidence[0].changed_fields, ["provider_resume_id"]);
  assert.deepEqual(reusedHostId.provider_evidence[0].notes, ["session_provider_resume_id"]);
});

test("each critical identity change reports its causal field", () => {
  const cases = [
    ["provider", "claude"], ["agent_id", "another"],
    ["agent_folder", "/task/agents/other"],
    ["matrix_binding_host_session_id", "other"], ["matrix_room_id", "!other:task"],
  ];
  for (const [field, value] of cases) {
    assert.throws(() => compareContinuityIdentities([source], [{ ...target, [field]: value }]),
      { code: `p233_session_${field}` });
  }
  for (const field of ["provider_resume_id", "provider_thread_id"]) {
    const result = compareContinuityIdentities([source], [{ ...target, [field]: "another" }]);
    assert.equal(result.verdict.passed, true, field);
    assert.deepEqual(result.provider_evidence[0].changed_fields, [field]);
  }
  assert.throws(() => compareContinuityIdentities([source], [{ ...target, session_id: "other" }]),
    { code: "p233_session_missing" });
  assert.throws(() => compareContinuityIdentities([source], [{ ...target, matrix_room_id: null }]),
    { code: "p233_session_matrix_room_id" });
  assert.throws(() => compareContinuityIdentities([source], [target, target]),
    { code: "p233_duplicate_runtime" });
  assert.throws(() => compareContinuityIdentities([source], []),
    { code: "p233_roster_changed" });
  assert.throws(() => qualifyContinuitySessions([source], [{ ...target, history_anchors: [] }], restore),
    { code: "p233_history_anchor_changed" });
});

test("fresh snapshot and restored Session use one comparison and persist bounded evidence before failure", (t) => {
  const { path, operationId } = receipt(t);
  const snapshot = { state: "prepared", restart_id: "fresh", runtime_snapshot: {
    sessions: [{ ...source, alive_before_restart: true, ready_before_restart: true }],
  } };
  assertFreshContinuitySnapshot({ sessions: [target] }, "fresh", snapshot, { path, operationId });
  recordContinuityRosterPending([source, { ...source, session_id: "host-b" }], [target],
    { path, operationId });
  assert.throws(() => qualifyContinuitySessions([source], [{ ...target, matrix_room_id: "!other:task",
    future_payload: { token: "do-not-write" } }], restore, { path, operationId }),
    { code: "p233_session_matrix_room_id" });
  const raw = readFileSync(path, "utf8");
  assert.doesNotMatch(raw, /do-not-write|never-retain|future_payload/);
  const retained = readContinuity(path, operationId);
  assert.equal(retained.schema, "oysterun.lifecycle_continuity.v1");
  assert.deepEqual(retained.identity_comparisons.map((row) =>
    [row.verdict.passed, row.verdict.pending === true]), [[true, false], [false, true], [false, false]]);
  assert.equal(retained.identity_comparisons[2].target[0].matrix_room_id, "!other:task");
  assert.equal(retained.identity_comparisons[2].normalized_source[0].resume_identity_kind, "provider_metadata");
  for (let i = 0; i < 14; i++) compareContinuityIdentities([source], [target], { path, operationId });
  const bounded = readContinuity(path, operationId).identity_comparisons;
  assert.equal(bounded.length, 12);
  assert.equal(bounded[0].verdict.check, "session_matrix_room_id");
  recordContinuityRecovery(path, operationId, new Error("first failure"));
  recordContinuityRecovery(path, operationId, new Error("later failure"));
  assert.equal(readContinuity(path, operationId).first_failure.message, "first failure");
});
