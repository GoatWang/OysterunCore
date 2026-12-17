// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareContinuityIdentities, qualifyContinuitySessions } from "./lifecycle-continuity.mjs";

// P412 requirement 1: a Session that no user message ever reached may get a fresh provider
// conversation across an update even when its room holds Host notices (Loop on/off).
function row(id, provider, resumeId, anchors, extra = {}) {
  return {
    session_id: id, provider, provider_resume_id: resumeId, provider_thread_id: resumeId,
    resume_identity_kind: "provider_metadata", adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
    agent_id: `agent-${id}`, agent_folder: `/agents/${id}`, matrix_binding_host_session_id: id,
    matrix_room_id: `!${id}:oysterun.local`, alive: true, ready: true,
    history_anchors: Array.from({ length: anchors }, (_, i) => ({ event_id: `$${id}-${i}`, sha256: "a".repeat(64) })),
    ...extra,
  };
}
const fresh = (previous) => ({ reason: "no_provider_conversation", previous_provider_resume_id: previous });
const restarted = (source, extra = {}) => ({
  ...source, provider_resume_id: "4d0c6d7b-new", provider_thread_id: "4d0c6d7b-new",
  provider_conversation_started_fresh: fresh(source.provider_resume_id), ...extra,
});
const failsWith = (check) => (error) => error.lifecycle_diagnostic?.check === check;

// The reproduced 8802/VM shape: Session A has two Host Loop notices (two anchors), never messaged.
const loopOnly = row("234b10e6", "claude", "defe12eb-old", 2, { provider_conversation: "none" });

test("P412 never-messaged Claude Session with only Host notices passes with the Host's own evidence", () => {
  const target = restarted(loopOnly, { provider_conversation: "none" });
  assert.equal(compareContinuityIdentities([loopOnly], [target]).verdict.passed, true);
  const restore = { restored: [{ session_id: loopOnly.session_id, restored_as_runtime: true, prompt_replay: false }], failed: [], skipped: [] };
  assert.equal(qualifyContinuitySessions([loopOnly], [target], restore).passed, true);
});

// P659 (C25): a changed provider id never fails continuity; the P412 rules
// now decide only whether the change is labelled a never-messaged fresh start.
const freshLabel = (source, target) => {
  const result = compareContinuityIdentities([source], [target]);
  assert.equal(result.verdict.passed, true);
  return result.provider_evidence[0]?.never_messaged_fresh_conversation;
};

test("P412 a baseline from an older source (no evidence for a Session with ids) takes the target's evidence for the same room", () => {
  const oldBaseline = { ...loopOnly, provider_conversation: null };
  assert.equal(freshLabel(oldBaseline, restarted(oldBaseline, { provider_conversation: "none" })), true);
  // The target's room has a user message: not labelled, still not a failure.
  assert.equal(freshLabel(oldBaseline, restarted(oldBaseline, { provider_conversation: "present" })), false);
  assert.equal(freshLabel(oldBaseline, restarted(oldBaseline, { provider_conversation: "unknown" })), false);
});

test("P412 a Session that a user message reached is not labelled never-messaged", () => {
  for (const evidence of ["present", "unknown"]) {
    const messaged = { ...loopOnly, provider_conversation: evidence };
    assert.equal(freshLabel(messaged, restarted(messaged, { provider_conversation: "none" })), false, evidence);
  }
  // Without the adapter's fresh-start report, or naming another id, the change is recorded unlabelled.
  assert.equal(freshLabel(loopOnly, restarted(loopOnly, { provider_conversation_started_fresh: null, provider_conversation: "none" })), false);
  assert.equal(freshLabel(loopOnly, restarted(loopOnly, { provider_conversation_started_fresh: fresh("other"), provider_conversation: "none" })), false);
});

test("P412 other identity fields and the retained history anchors still have to match exactly", () => {
  const target = restarted(loopOnly, { provider_conversation: "none" });
  assert.throws(() => compareContinuityIdentities([loopOnly], [{ ...target, matrix_room_id: "!other:oysterun.local" }]),
    failsWith("session_matrix_room_id"));
  assert.throws(() => compareContinuityIdentities([loopOnly], [{ ...target, agent_folder: "/agents/elsewhere" }]),
    failsWith("session_agent_folder"));
  const restore = { restored: [{ session_id: loopOnly.session_id, restored_as_runtime: true, prompt_replay: false }], failed: [], skipped: [] };
  assert.throws(() => qualifyContinuitySessions([loopOnly], [{ ...target, history_anchors: target.history_anchors.slice(1) }], restore),
    failsWith("history_anchor_changed"));
});

test("P412 Codex/Grok Sessions without provider ids and the P326 empty-room rule behave as before", () => {
  const codex = { ...row("c0de", "codex", null, 0), provider_thread_id: null, provider_conversation: "none" };
  assert.equal(compareContinuityIdentities([codex], [codex]).verdict.passed, true);
  const empty = row("043966ca", "claude", "428fde77-old", 0, { provider_conversation: null });
  assert.equal(compareContinuityIdentities([empty], [restarted(empty)]).verdict.passed, true);
});

test("P412 the Host records the never-messaged evidence for every real-provider Session in the baseline", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const start = server.indexOf("function buildHostContinuityObservation(");
  const body = server.slice(start, server.indexOf("\nfunction ", start + 10));
  assert.match(body, /provider_conversation: \["codex", "claude", "xai", "agy", "opencode"\]\.includes\(row\.provider\)\n\s+\? readSessionProviderConversationEvidence\(\{ session_id: row\.session_id \}\) : null,/);
  assert.doesNotMatch(body, /!row\.provider_resume_id && !row\.provider_thread_id\n\s+\? readSessionProviderConversationEvidence/);
});
