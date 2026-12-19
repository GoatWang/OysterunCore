import { hostStoragePath, resolveLifecycleStorageReference } from "./storage-layout.mjs";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, fchmodSync, lstatSync, mkdirSync, openSync, rmSync,
  readFileSync, renameSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { compareOysterunSemver } from "./npm-update-policy.mjs";
import { fileURLToPath } from "node:url";
import { sanitizeLifecycleDiagnostic } from "./lifecycle-diagnostics.mjs";
import { retireHostRestartRestoreState } from "./restart-restore-state.mjs";
import { channel } from "node:diagnostics_channel";

// One operation-owned record shared by normal updates and the bounded legacy
// adapter. Lower-case lifecycle/UI statuses remain projections of this record.
export const CONTINUITY_STATES = Object.freeze([
  "PREPARED", "PACKAGE_SWITCHED", "SERVICE_RESTARTED", "HOST_QUALIFIED",
  "SESSIONS_QUALIFIED", "TUNNEL_QUALIFIED", "COMMITTED", "CLEANED",
]);
// P412: TARGET_RETAINED closes an update forward on the running target: a
// later check failed after the target passed Host qualification. Like
// COMMITTED, only cleanup remains; it then advances to CLEANED.
export const CONTINUITY_TARGET_RETAINED_STATE = "TARGET_RETAINED";
export const CONTINUITY_SCHEMA = "oysterun.lifecycle_continuity.v1";
export const RECOVERY_IDENTITY_SCHEMA = "oysterun.recovery_identity.v1";
const durableBoundaryChannel = channel("oysterun.lifecycle.continuity.durable");
function publishDurableBoundary(path, receipt) {
  durableBoundaryChannel.publish({ path, operation_id: receipt.operation_id, state: receipt.state });
  return receipt;
}

export function continuityFailure(stage, check, message) {
  const error = new Error(message);
  error.code = `p233_${check}`;
  error.lifecycle_diagnostic = { stage, check, code: error.code, result: "failed" };
  return error;
}

function requireValue(condition, stage, check, message) {
  if (!condition) throw continuityFailure(stage, check, message);
}

const identityFields = ["session_id", "provider", "provider_resume_id", "provider_thread_id",
  "agent_id", "agent_folder", "matrix_binding_host_session_id", "matrix_room_id", "resume_identity_kind"];
const baselineHostFields = new Set(["version", "pid", "port", "stack", "package_root", "process_cwd",
  "node_version", "runtime_identity_digest", "device_id", "config_dir", "host_folder",
  "browser_root", "connection_mode", "managed_endpoint", "direct_host_url", "service_definition_sha256",
  "service_definition_path"]);
const baselineSessionFields = new Set([...identityFields, "adapter_resume_identity_kind", "adapter_registered",
  "alive", "ready", "history_anchors", "observation_error", "provider_conversation"]);
const requiredIdentityFields = ["session_id", "provider", "agent_id", "agent_folder",
  "matrix_binding_host_session_id", "matrix_room_id"];
const realProviders = new Set(["codex", "claude", "xai", "agy", "opencode"]);
const bounded = (value) => typeof value === "string" && value.length <= 2048 && value.trim() === value && value.length > 0 ? value : null;

// P659 (C25, Owner 2026-11-24 direction "check outcomes"): only the
// Oysterun-owned Session identity can fail continuity: the same Session,
// provider, Agent, folder and Matrix room. Provider resume/thread ids and the
// resume identity kind are provider-owned (providers rewrite them; a Session
// that no user message reached has none) and are kept as evidence
// (provider_evidence), never a failure by themselves. Whether the Session
// continues is proved by the outcome checks: listed after the action, alive,
// ready, and every committed history anchor still present.
const ownedIdentityFields = requiredIdentityFields;

// The adapter's declared mode is captured by the Host, never inferred from
// the provider name or a Session ID.
export function canonicalizeContinuityIdentity(row) {
  const identity = Object.fromEntries(identityFields.map((key) => [key, bounded(row?.[key])]));
  identity.schema = RECOVERY_IDENTITY_SCHEMA;
  const adapterKind = bounded(row?.adapter_resume_identity_kind);
  const missing = requiredIdentityFields.find((key) => !identity[key]);
  if (missing) return { identity, error: `session_${missing}`, provider_evidence: null };
  if (identity.matrix_binding_host_session_id !== identity.session_id) {
    return { identity, error: "session_matrix_binding_host_session_id", provider_evidence: null };
  }
  return { identity, error: null, provider_evidence: providerResumeEvidence(identity, row, adapterKind) };
}

// The pre-P659 provider-id rules, kept as evidence only.
function providerResumeEvidence(identity, row, adapterKind) {
  const fixture = adapterKind === "host_session" && row?.adapter_registered === true &&
    !realProviders.has(identity.provider);
  if (identity.resume_identity_kind === "host_session") {
    if (!fixture || identity.provider_resume_id ||
      (identity.provider_thread_id && identity.provider_thread_id !== identity.session_id))
      return "session_resume_identity_kind";
  } else if (identity.resume_identity_kind === "provider_metadata" || identity.resume_identity_kind === null) {
    // P326 extension 2: a real-provider Session that no user message ever reached (Host transcript
    // evidence "none") has no provider conversation yet, e.g. Codex before its first message.
    if (realProviders.has(identity.provider) && adapterKind === "provider_metadata" &&
      row?.adapter_registered === true && row?.provider_conversation === "none" &&
      !identity.provider_resume_id && !identity.provider_thread_id) {
      identity.resume_identity_kind = "provider_metadata";
      return null;
    }
    if (!realProviders.has(identity.provider) || adapterKind !== "provider_metadata" ||
      row?.adapter_registered !== true || !identity.provider_resume_id ||
      !identity.provider_thread_id || identity.provider_resume_id === identity.session_id ||
      identity.provider_thread_id === identity.session_id)
      return "session_provider_resume_id";
    // The sole legacy representation exception is an absent source mode with
    // provider-owned identity already present. Both observations use this mode.
    identity.resume_identity_kind = "provider_metadata";
  } else return "session_resume_identity_kind";
  return null;
}

// P326: restart-only recovery continues on the exact original package; a Host stuck in it (RE1)
// must also complete after a later Oysterun version (the fix) is installed. Only that is accepted
// in addition; the service definition, retained snapshot and Session/Host/route checks stay exact.
export function resolveRestartRecoveryPackageVersion({ source, activePackageTreeSha256, activeManifest }) {
  if (source?.package_tree_sha256 && activePackageTreeSha256 === source.package_tree_sha256) return source.version;
  return activeManifest?.name === "oysterun" && compareOysterunSemver(activeManifest.version, source?.version) === 1
    ? activeManifest.version : null;
}

// P659 (C6, Verifier D6): the running Host may still run the Node executable it started with after a same-ABI patch
// change behind the recorded path (its real path then differs from the refreshed identity). Only the compatibility
// level must match: module ABI, platform and architecture.
export function assertRunningHostNodeCompatible({ processInfo = process, toolchain, fix }) {
  if (String(processInfo.versions?.modules) !== String(toolchain.node_abi) || processInfo.platform !== toolchain.platform ||
      processInfo.arch !== toolchain.architecture) {
    throw continuityFailure("host_qualification", "running_node",
      `Running Host Node has a different compatibility level than the persisted Node runtime (field node_abi); fix: ${fix}`);
  }
  return true;
}

export function hasCompleteContinuityResumeIdentity(row) {
  return canonicalizeContinuityIdentity(row).error === null;
}

function boundedIdentityObservation(rows) {
  return Array.isArray(rows) ? rows.slice(0, 256).map((row) => ({
    ...Object.fromEntries(identityFields.map((key) => [key, bounded(row?.[key])])),
    adapter_resume_identity_kind: bounded(row?.adapter_resume_identity_kind),
    adapter_registered: row?.adapter_registered === true,
    alive: row?.alive === true, ready: row?.ready === true,
    history_anchors: Array.isArray(row?.history_anchors) ? row.history_anchors.slice(0, 8).map((anchor) => ({
      event_id: bounded(anchor?.event_id), sha256: /^[a-f0-9]{64}$/i.test(anchor?.sha256 || "") ? anchor.sha256 : null,
    })) : null,
    provider_conversation_started_fresh: row?.provider_conversation_started_fresh
      ? { reason: bounded(row.provider_conversation_started_fresh.reason),
        previous_provider_resume_id: bounded(row.provider_conversation_started_fresh.previous_provider_resume_id) }
      : null,
    provider_conversation: bounded(row?.provider_conversation),
  })) : null;
}

// P326 extension 2: a retained row recorded before the Host carried this evidence (or a restart
// snapshot row) with no provider ids takes the current Host's transcript evidence for the same
// Session; "none" now means no user message ever reached it. Any other evidence is not borrowed.
function withCurrentProviderConversationEvidence(sourceRow, targetRow) {
  if (!sourceRow || sourceRow.provider_conversation != null || bounded(sourceRow.provider_resume_id) ||
    bounded(sourceRow.provider_thread_id) || targetRow?.session_id !== sourceRow.session_id ||
    targetRow?.provider_conversation !== "none") return sourceRow;
  return { ...sourceRow, provider_conversation: "none" };
}

// P326 extension 2: a Session with no history anchors that had no provider conversation may keep
// none or start its first one after the restart; only its provider ids may differ.
function isUnstartedProviderConversationForNeverMessagedSession(sourceRow, before) {
  return sourceRow?.provider_conversation === "none" &&
    Array.isArray(sourceRow?.history_anchors) && sourceRow.history_anchors.length === 0 &&
    !before.identity.provider_resume_id && !before.identity.provider_thread_id;
}

// P326: a Claude Session with no committed history (no anchors) whose restore found no Claude
// conversation for its exact retained id started a fresh one; only its provider ids may differ.
// P412: the same applies when the room holds history but the Host's own evidence shows that no user
// message ever reached the Session (Host and Loop notices are not user messages). A baseline taken
// by an older source Host recorded that evidence only for Sessions without provider ids; then the
// target's evidence for the same room stands in: a room with no user message now had none before,
// and every retained history anchor is still required to be present and unchanged.
function isFreshProviderConversationForNeverMessagedSession(sourceRow, before, targetRow) {
  const fresh = targetRow?.provider_conversation_started_fresh;
  if (fresh?.reason !== "no_provider_conversation" || !before.identity.provider_resume_id ||
    fresh.previous_provider_resume_id !== before.identity.provider_resume_id) return false;
  const noHistory = before.identity.provider === "claude" &&
    Array.isArray(sourceRow?.history_anchors) && sourceRow.history_anchors.length === 0;
  const neverMessaged = sourceRow?.provider_conversation === "none" ||
    (sourceRow?.provider_conversation == null && targetRow?.provider_conversation === "none");
  return noHistory || neverMessaged;
}

function boundedBaseline(baseline) {
  const host = Object.fromEntries(Object.entries(baseline.host).filter(([key]) => baselineHostFields.has(key))
    .map(([key, value]) => [key, ["pid", "port"].includes(key)
      ? (Number.isSafeInteger(value) && value > 0 ? value : null) : bounded(value)]));
  const sessions = baseline.sessions.slice(0, 256).map((row) => Object.fromEntries(
    Object.entries(row).filter(([key]) => baselineSessionFields.has(key)).map(([key, value]) => [key,
      key === "history_anchors" ? (Array.isArray(value) ? value.slice(0, 8).map((anchor) => ({
        event_id: bounded(anchor?.event_id), sha256: bounded(anchor?.sha256),
      })) : null) : ["alive", "ready", "adapter_registered"].includes(key)
        ? value === true : bounded(value)])));
  return { host, sessions, captured_at: bounded(baseline.captured_at) };
}

export function compareContinuityIdentities(expected, observed, { path = null, operationId = null, stage = "session_qualification" } = {}) {
  const target = boundedIdentityObservation(observed);
  const source = boundedIdentityObservation(expected)?.map((row) =>
    withCurrentProviderConversationEvidence(row, target?.find((entry) => entry.session_id === row.session_id)));
  const normalizedSource = source?.map(canonicalizeContinuityIdentity) || [];
  const normalizedTarget = target?.map(canonicalizeContinuityIdentity) || [];
  let check = !source || !target ? "roster_missing" :
    source.length !== expected.length || target.length !== observed.length ? "roster_limit" : null;
  if (!check && new Set(target.map((row) => row.session_id)).size !== target.length) check = "duplicate_runtime";
  if (!check && source.length !== target.length) check = "roster_changed";
  for (let index = 0; !check && index < source.length; index++) {
    const before = normalizedSource[index];
    const afterIndex = target.findIndex((row) => row.session_id === source[index].session_id);
    if (afterIndex < 0) { check = "session_missing"; break; }
    const after = normalizedTarget[afterIndex];
    if (before.error || after.error) { check = before.error || after.error; break; }
    for (const key of ownedIdentityFields) {
      if (before.identity[key] !== after.identity[key]) { check = `session_${key}`; break; }
    }
  }
  const providerEvidence = providerIdentityEvidence(source, target, normalizedSource, normalizedTarget);
  const evidence = { schema: RECOVERY_IDENTITY_SCHEMA, stage, source, target,
    normalized_source: normalizedSource.map((row) => row.identity),
    normalized_target: normalizedTarget.map((row) => row.identity),
    provider_evidence: providerEvidence,
    verdict: { passed: !check, check } };
  persistContinuityIdentityEvidence(evidence, { path, operationId });
  if (check) throw continuityFailure(stage, check, `Continuity identity failed ${check}.`);
  return evidence;
}

// P659: provider-owned id changes are recorded, not judged. A fresh
// conversation for a never-messaged Session (P326/P412) is labelled as such.
function providerIdentityEvidence(source, target, normalizedSource, normalizedTarget) {
  const rows = [];
  for (let index = 0; Array.isArray(source) && Array.isArray(target) && index < source.length; index++) {
    const afterIndex = target.findIndex((row) => row.session_id === source[index].session_id);
    if (afterIndex < 0) continue;
    const before = normalizedSource[index], after = normalizedTarget[afterIndex];
    const changed = ["provider_resume_id", "provider_thread_id", "resume_identity_kind"]
      .filter((key) => before.identity[key] !== after.identity[key]);
    const notes = [before.provider_evidence, after.provider_evidence].filter(Boolean);
    if (changed.length === 0 && notes.length === 0) continue;
    const freshConversation = isFreshProviderConversationForNeverMessagedSession(
      source[index], before, target[afterIndex]) ||
      isUnstartedProviderConversationForNeverMessagedSession(source[index], before);
    rows.push({ session_id: source[index].session_id, changed_fields: changed, notes,
      never_messaged_fresh_conversation: freshConversation });
  }
  return rows;
}

function persistContinuityIdentityEvidence(evidence, { path = null, operationId = null } = {}) {
  if (path) {
    const receipt = readContinuity(path, operationId);
    receipt.identity_comparisons ||= [];
    receipt.identity_comparisons.push(evidence);
    // Keep retries bounded while preserving the first terminal failure ahead
    // of a transient pending observation. A pending subset must never evict
    // the raw/normalized evidence that caused the actual rollback.
    if (receipt.identity_comparisons.length > 12) {
      const firstFailure = receipt.identity_comparisons.find((row) =>
        row.verdict.passed === false && row.verdict.pending !== true);
      const firstPending = receipt.identity_comparisons.find((row) => row.verdict.pending === true);
      const retainedPriority = firstFailure || firstPending;
      const tail = receipt.identity_comparisons.slice(-12);
      receipt.identity_comparisons = retainedPriority && !tail.includes(retainedPriority)
        ? [retainedPriority, ...tail.slice(-11)] : tail;
    }
    writeContinuityAtomic(path, receipt);
  }
}

// A restart receipt can be complete before every restored provider runtime is
// observable in the live roster. Preserve the full bounded observation before
// waiting, while a separate exact-subset qualification validates every runtime
// that is already visible. This pending verdict is not a continuity PASS.
export function recordContinuityRosterPending(expected, observed,
  { path = null, operationId = null, stage = "session_qualification" } = {}) {
  const source = boundedIdentityObservation(expected), target = boundedIdentityObservation(observed);
  const normalizedSource = source?.map(canonicalizeContinuityIdentity) || [];
  const normalizedTarget = target?.map(canonicalizeContinuityIdentity) || [];
  const evidence = { schema: RECOVERY_IDENTITY_SCHEMA, stage, source, target,
    normalized_source: normalizedSource.map((row) => row.identity),
    normalized_target: normalizedTarget.map((row) => row.identity),
    verdict: { passed: false, pending: true, check: "roster_changed" } };
  persistContinuityIdentityEvidence(evidence, { path, operationId });
  return evidence;
}

export function continuityDigest(value) {
  return createHash("sha256").update(typeof value === "string" || Buffer.isBuffer(value)
    ? value : JSON.stringify(value)).digest("hex");
}

export function writeContinuityBytesAtomic(path, bytes, { mode = 0o600 } = {}) {
  path = resolveLifecycleStorageReference(path);
  requireValue(isAbsolute(path), "receipt", "absolute_path", "Continuity receipt requires an absolute path.");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path)) {
    const stat = lstatSync(path);
    requireValue(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && (!process.getuid || stat.uid === process.getuid()), "receipt", "regular_file", "Continuity receipt must be an invoking-user regular file.");
  }
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, bytes);
    fchmodSync(fd, mode & 0o777);
    fsyncSync(fd);
    closeSync(fd); fd = undefined;
    renameSync(temporary, path);
    const directory = openSync(dirname(path), "r");
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(temporary, { force: true });
  }
  return path;
}

export function writeContinuityAtomic(path, value) {
  writeContinuityBytesAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
  return value;
}

export function continuityReceiptPath(configDir, operationId) {
  requireValue(/^[a-zA-Z0-9-]+$/.test(operationId || ""), "receipt", "operation_id", "Invalid lifecycle operation identity.");
  return hostStoragePath(resolve(configDir), "operation_logs", `continuity-${operationId}.json`);
}

export function readContinuity(path, operationId) {
  path = resolveLifecycleStorageReference(path);
  const stat = lstatSync(path);
  requireValue(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && (!process.getuid || stat.uid === process.getuid()), "receipt", "regular_file", "Continuity receipt must be an invoking-user regular file.");
  const receipt = JSON.parse(readFileSync(path, "utf8"));
  requireValue(receipt.schema === CONTINUITY_SCHEMA && receipt.operation_id === operationId,
    "receipt", "operation_binding", "Continuity receipt belongs to a different operation.");
  requireValue(Array.isArray(receipt.transitions) && receipt.transitions.length > 0,
    "receipt", "transition_history", "Continuity transition history is missing.");
  requireValue(receipt.baseline_digest === continuityDigest(receipt.baseline),
    "receipt", "baseline_identity", "Retained continuity baseline changed.");
  let previous = null;
  for (const [index, transition] of receipt.transitions.entries()) {
    const next = previous === "TARGET_RETAINED" ? "CLEANED" : CONTINUITY_STATES[CONTINUITY_STATES.indexOf(previous) + 1];
    const recovery = ["RECOVERY_REQUIRED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(transition.state);
    requireValue(transition.sequence === index + 1 && Number.isFinite(Date.parse(transition.at)) &&
      (index === 0 ? transition.state === "PREPARED" :
        recovery ? !["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(previous) :
          (CONTINUITY_STATES.includes(previous) || previous === "TARGET_RETAINED") && transition.state === next),
    "receipt", "transition_history", "Continuity transition history is inconsistent.");
    previous = transition.state;
    if (transition.state.endsWith("_QUALIFIED")) requireValue(transition.evidence?.passed === true &&
      receipt.qualifications?.[transition.state]?.passed === true, "receipt", "qualification_evidence", "Durable qualification has no positive evidence.");
  }
  requireValue(previous === receipt.state, "receipt", "transition_history", "Continuity state differs from its durable history.");
  if (receipt.state === "ROLLED_BACK_HEALTHY") requireValue(receipt.rollback_problem
    // P450: the previous version is back and its Host passed; a Session that
    // did not come back is recorded as the problem instead of the full proof.
    ? receipt.recovery_qualification?.host?.passed === true && receipt.rollback_problem.failed_check
    : ["host", "sessions", "tunnel"].every((key) => receipt.recovery_qualification?.[key]?.passed === true),
  "receipt", "rollback_evidence", "Healthy rollback requires the full prior-state qualification.");
  if (receipt.transitions.some((transition) => transition.state === "TARGET_RETAINED")) requireValue(
    receipt.target_retention?.host?.passed === true, "receipt", "target_retention_evidence", "A retained target requires its Host qualification.");
  return receipt;
}

// The final live Sessions are captured by the running coordinator immediately before
// its handoff gate closes. Installation may take minutes; the initial live Sessions
// must never silently stand in for this fresh capture.
export function assertFreshContinuitySnapshot(baseline, restartId, restartState, evidence = {}) {
  requireValue(restartId && Array.isArray(baseline?.sessions), "preparation", "fresh_roster_identity", "Fresh live Session identity is missing.");
  const ids = baseline.sessions.map((row) => row.session_id);
  const saved = restartState?.runtime_snapshot?.sessions?.filter((row) => row.alive_before_restart || row.ready_before_restart);
  requireValue(restartState?.state === "prepared" && restartState.restart_id === restartId && Array.isArray(saved),
    "preparation", "fresh_snapshot_roster", "Fresh live Sessions differ from the exact prepared Session snapshot; stop before handoff.");
  compareContinuityIdentities(saved.map((row) => ({ ...row,
    provider_thread_id: row.provider_thread_id || row.provider_resume_id || null })),
  baseline.sessions, { ...evidence, stage: "preparation" });
  requireValue(new Set(ids).size === ids.length && baseline.sessions.every((row) => row.session_id &&
    hasCompleteContinuityResumeIdentity(row) && !row.observation_error && Array.isArray(row.history_anchors)),
  "preparation", "fresh_roster_complete", "Fresh Session resume/history identities are incomplete.");
}

export function bindFreshContinuityBaseline(path, operationId, baseline, restartId, restartState) {
  const receipt = readContinuity(path, operationId);
  requireValue((["PREPARED", "PACKAGE_SWITCHED"].includes(receipt.state) ||
      (receipt.state === "RECOVERY_REQUIRED" && !receipt.restart_id)) && !receipt.restart_attempted,
    "preparation", "fresh_roster_boundary", "The fresh live Sessions cannot change after restart begins.");
  requireValue(baseline?.host?.pid === receipt.baseline.host.pid,
    "preparation", "fresh_roster_identity", "Fresh live Sessions must come from the retained running Host.");
  assertFreshContinuitySnapshot(baseline, restartId, restartState, { path, operationId });
  requireValue(baseline.sessions.length <= 256, "preparation", "roster_limit", "Too many live Sessions for bounded continuity evidence.");
  receipt.initial_baseline_digest ||= receipt.baseline_digest;
  receipt.baseline = boundedBaseline(baseline);
  receipt.baseline_digest = continuityDigest(receipt.baseline);
  receipt.restart_id = restartId;
  return writeContinuityAtomic(path, receipt);
}


export function prepareContinuity({ path, operationId, source, target, baseline, operationRoot = null, transactionKind = "update", authority = {} }) {
  requireValue(!existsSync(path), "receipt", "already_prepared", "Continuity operation is already prepared; recover that operation.");
  requireValue(source?.version && target?.version && source?.runtime_identity_digest &&
    source.runtime_identity_digest === target.runtime_identity_digest,
  "preparation", "source_target_identity", "Source and target runtime identities must be complete and equal.");
  requireValue(baseline?.host && Array.isArray(baseline.sessions) && baseline.captured_at,
    "preparation", "fresh_live_sessions", "A fresh Host and dynamic Session baseline is required.");
  requireValue(baseline.sessions.length <= 256, "preparation", "roster_limit", "Too many live Sessions for bounded continuity evidence.");
  const ids = baseline.sessions.map((row) => row.session_id);
  requireValue(ids.every(Boolean) && new Set(ids).size === ids.length,
    "preparation", "unique_roster", "The fresh live Sessions have missing or duplicate identities.");
  const retainedBaseline = boundedBaseline(baseline);
  return publishDurableBoundary(path, writeContinuityAtomic(path, {
    ...authority, schema: CONTINUITY_SCHEMA, operation_id: operationId, transaction_kind: transactionKind,
    source, target, baseline: retainedBaseline, baseline_digest: continuityDigest(retainedBaseline), operation_root: operationRoot,
    state: "PREPARED", restart_attempted: false, first_failure: null, qualifications: {},
    transitions: [{ sequence: 1, state: "PREPARED", at: new Date().toISOString() }],
  }));
}

export function advanceContinuity(path, operationId, state, evidence = {}) {
  const receipt = readContinuity(path, operationId);
  if (receipt.state === state) return receipt;
  const currentIndex = CONTINUITY_STATES.indexOf(receipt.state);
  const expected = receipt.state === "TARGET_RETAINED" ? "CLEANED"
    : currentIndex >= 0 ? CONTINUITY_STATES[currentIndex + 1] : null;
  requireValue(expected === state, "receipt", "transition_order",
    `Cannot advance lifecycle from ${receipt.state} to ${state}.`);
  if (state === "COMMITTED") {
    for (const required of ["HOST_QUALIFIED", "SESSIONS_QUALIFIED", "TUNNEL_QUALIFIED"]) {
      requireValue(receipt.qualifications[required]?.passed === true,
        "commit", "qualification_required", `${required} must pass before commit.`);
    }
  }
  if (state.endsWith("_QUALIFIED")) {
    requireValue(evidence.passed === true, "qualification", "positive_proof_required", `${state} requires positive proof.`);
    receipt.qualifications[state] = evidence;
  }
  if (state === "COMMITTED") {
    retireHostRestartRestoreState({ configDir: receipt.baseline.host.config_dir, restartId: receipt.restart_id });
    receipt.snapshot_replay_retired_at = new Date().toISOString();
    receipt.user_path_verification = continuityUserPathExpectation(
      evidence.final_qualification?.tunnel || receipt.qualifications.TUNNEL_QUALIFIED
    );
  }
  receipt.state = state;
  receipt.transitions.push({ sequence: receipt.transitions.length + 1, state, at: new Date().toISOString(), evidence });
  return publishDurableBoundary(path, writeContinuityAtomic(path, receipt));
}

export function recordContinuityRestartAttempt(path, operationId) {
  const receipt = readContinuity(path, operationId);
  requireValue(!["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(receipt.state),
    "restart", "terminal_operation", "A terminal operation cannot restart again.");
  receipt.restart_attempted = true;
  receipt.restart_attempted_at ||= new Date().toISOString();
  return writeContinuityAtomic(path, receipt);
}


function continuityUserPathExpectation(tunnel) {
  const verified = Boolean(tunnel?.host?.pid && tunnel.authenticated_user_path?.pid === tunnel.host.pid);
  return { status: verified ? "verified" : "pending", origin: tunnel?.origin || null,
    pid: tunnel?.host?.pid || null,
    observed_at: verified ? tunnel.authenticated_user_path.observed_at || null : null };
}

export function recordContinuityRecovery(path, operationId, error, qualification = null) {
  const receipt = readContinuity(path, operationId);
  if (receipt.state === "ROLLED_BACK_HEALTHY") return receipt;
  requireValue(!["COMMITTED", "CLEANED", "TARGET_RETAINED"].includes(receipt.state), "recovery", "already_committed", "A committed operation cannot roll back.");
  const diagnostic = error?.lifecycle_diagnostic;
  const failure = {
    stage: diagnostic?.stage || "recovery", check: diagnostic?.check || "transaction_failed",
    code: error?.code || "p233_transaction_failed", message: sanitizeLifecycleDiagnostic(error?.message || String(error)),
    restart_attempted: receipt.restart_attempted,
    at: new Date().toISOString(),
  };
  receipt.first_failure ||= failure;
  const qualified = qualification?.host?.passed === true && qualification?.sessions?.passed === true && qualification?.tunnel?.passed === true;
  // first_failure stays the root cause; a repeated recovery attempt records
  // its own outcome so the owner sees the latest failure, not only the first.
  if (!qualified && diagnostic?.check !== "recovery_requested") receipt.latest_failure = failure;
  if (qualified) {
    retireHostRestartRestoreState({ configDir: receipt.baseline.host.config_dir, restartId: receipt.restart_id });
    receipt.snapshot_replay_retired_at = new Date().toISOString();
    receipt.user_path_verification = continuityUserPathExpectation(qualification.tunnel);
  }
  receipt.state = qualified ? "ROLLED_BACK_HEALTHY" : "RECOVERY_REQUIRED";
  receipt.recovery_qualification = qualification;
  receipt.transitions.push({ sequence: receipt.transitions.length + 1, state: receipt.state, at: new Date().toISOString() });
  return writeContinuityAtomic(path, receipt);
}

// P450 (Owner Q2 A applied to the automatic return): the previous package and
// Host are back and the Host passed its check, but a later Session check did
// not pass. Keep the returned Host, record the failed check and the one
// re-attach, and close the operation as rolled back with a problem.
export function recordContinuityRecoveryWithProblem(path, operationId, error, { host, failure, reattach = null }) {
  const receipt = readContinuity(path, operationId);
  requireValue(!["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(receipt.state),
    "recovery", "terminal_operation", "A closed operation cannot record its return again.");
  requireValue(host?.passed === true && receipt.paired_restore_completed_at && failure,
    "recovery", "rollback_problem_evidence", "A return with a problem requires the restored package, its passed Host check and the failed check.");
  const describe = (value) => {
    const diagnostic = value?.lifecycle_diagnostic;
    return { stage: diagnostic?.stage || "recovery", check: diagnostic?.check || "transaction_failed",
      code: value?.code || "p233_transaction_failed", message: sanitizeLifecycleDiagnostic(value?.message || String(value)),
      restart_attempted: receipt.restart_attempted, at: new Date().toISOString() };
  };
  receipt.first_failure ||= describe(error);
  receipt.rollback_problem = { failed_check: describe(failure),
    reattach: reattach && typeof reattach === "object" ? reattach : null, at: new Date().toISOString() };
  retireHostRestartRestoreState({ configDir: receipt.baseline.host.config_dir, restartId: receipt.restart_id });
  receipt.snapshot_replay_retired_at = new Date().toISOString();
  receipt.user_path_verification = continuityUserPathExpectation(null);
  receipt.state = "ROLLED_BACK_HEALTHY";
  receipt.recovery_qualification = { host, sessions: null, tunnel: null };
  receipt.transitions.push({ sequence: receipt.transitions.length + 1, state: receipt.state, at: new Date().toISOString() });
  return writeContinuityAtomic(path, receipt);
}

// P412: keep the running target instead of rolling back. `qualification.host`
// must be a passed Host qualification of the target that is still the sole
// listener. The failed later check is recorded, not repaired.
export function retainContinuityTarget(path, operationId, { reason, failure, qualification, observedVersion, reattach = null }) {
  const receipt = readContinuity(path, operationId);
  requireValue(!["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(receipt.state),
    "recovery", "terminal_operation", "A closed operation cannot retain its target again.");
  requireValue(qualification?.host?.passed === true && reason === "post_host_qualification_check_failed" && failure,
    "recovery", "target_retention_evidence", "Retaining the target requires its passed Host qualification and the failed check.");
  requireValue(observedVersion === receipt.target.version,
    "recovery", "target_retention_version", "Only the update target can be retained.");
  const diagnostic = failure?.lifecycle_diagnostic;
  const failed = failure ? { stage: diagnostic?.stage || "recovery", check: diagnostic?.check || "transaction_failed",
    code: failure.code || "p233_transaction_failed", message: sanitizeLifecycleDiagnostic(failure.message || String(failure)),
    restart_attempted: receipt.restart_attempted, at: new Date().toISOString() } : null;
  receipt.first_failure ||= failed;
  if (failed) receipt.latest_failure = failed;
  receipt.target_retention = { reason, observed_version: observedVersion, failed_check: failed,
    host: qualification.host, sessions: qualification.sessions || null, tunnel: qualification.tunnel || null,
    // P450: the one automatic re-attach of the original snapshot's Sessions.
    reattach: reattach && typeof reattach === "object" ? reattach : null,
    at: new Date().toISOString() };
  retireHostRestartRestoreState({ configDir: receipt.baseline.host.config_dir, restartId: receipt.restart_id });
  receipt.snapshot_replay_retired_at = new Date().toISOString();
  receipt.user_path_verification = continuityUserPathExpectation(qualification.tunnel);
  receipt.state = "TARGET_RETAINED";
  receipt.transitions.push({ sequence: receipt.transitions.length + 1, state: receipt.state, at: new Date().toISOString() });
  return publishDurableBoundary(path, writeContinuityAtomic(path, receipt));
}

export function assertContinuityFinalizable(path, operationId) {
  const receipt = readContinuity(path, operationId);
  requireValue(["COMMITTED", "CLEANED", "TARGET_RETAINED"].includes(receipt.state), "cleanup", "commit_required",
    "Rollback resources are retained until the lifecycle receipt is COMMITTED.");
  return receipt;
}

export function assertConfirmedUpdateTarget({ currentVersion, targetVersion, expectedCurrentVersion, expectedTargetVersion, source }) {
  if (source !== "terminal") {
    requireValue(expectedCurrentVersion === currentVersion && expectedTargetVersion === targetVersion,
      "confirmation", "stale_target", "The confirmed update changed. Check for updates and confirm the exact version again.");
  }
  const comparison = compareOysterunSemver(targetVersion, currentVersion);
  requireValue(comparison === 1, "confirmation", comparison === -1 ? "downgrade_rejected" : "no_newer_version",
    "No newer Oysterun version is available. Reinstall and downgrade are not update operations.");
  return { current_version: currentVersion, target_version: targetVersion };
}

// P296 retired connection_mode and the Direct URL. A transaction started by a
// pre-P296 package compares them by equality with its retained baseline, so a
// Host observation carries the retained values (never used as this Host's
// address); every live identity field is still observed and compared.
export const RETIRED_CONTINUITY_HOST_FIELDS = Object.freeze(["connection_mode", "direct_host_url"]);
export function carryRetiredContinuityHostFields(host, retainedHost) {
  for (const key of RETIRED_CONTINUITY_HOST_FIELDS) {
    if (retainedHost && Object.hasOwn(retainedHost, key)) host[key] = retainedHost[key];
  }
  return host;
}

export function qualifyContinuityHost(baseline, observed, { version, runtimeIdentityDigest, expectNewPid = true, definitionDigest }) {
  requireValue(observed && observed.version === version, "host_qualification", "package_version", "Running Host version differs from the transaction target.");
  requireValue(observed.runtime_identity_digest === runtimeIdentityDigest && /^v?22\./.test(observed.node_version),
    "host_qualification", "node_identity", "Running Host Node 22 identity differs from the retained runtime.");
  // P296 retired connection_mode and the Direct URL: a receipt taken before
  // the upgrade may still hold them, but they are no longer Host identity.
  for (const key of ["config_dir", "browser_root", "host_folder", "port", "stack"]) {
    requireValue(Object.hasOwn(baseline, key) && baseline[key] === observed[key],
      "host_qualification", `host_${key}`, `Retained Host ${key} changed.`);
  }
  // P848: Local-only / unbound Hosts may legitimately have absent or cleared
  // remote URLs and/or absent device_id. A non-null replacement to a different
  // device_id or managed_endpoint still fails closed.
  for (const key of ["device_id", "managed_endpoint"]) {
    const baseVal = baseline[key] ?? null;
    const obsVal = observed[key] ?? null;
    const allowedLocalClear = key === "managed_endpoint" && obsVal === null && observed.managed_tunnel_enabled === false;
    const allowedAbsentOnLocal = baseVal === null && obsVal === null;
    const exactMatch = Object.hasOwn(baseline, key) && baseVal === obsVal;
    requireValue(exactMatch || allowedAbsentOnLocal || allowedLocalClear,
      "host_qualification", `host_${key}`, `Retained Host ${key} changed.`);
  }
  requireValue(Number.isInteger(observed.pid) && observed.pid > 0 && (!expectNewPid || observed.pid !== baseline.pid),
    "host_qualification", "replacement_pid", "Expected one new Host process identity.");
  if (baseline.package_root) {
    requireValue(observed.package_root === baseline.package_root && observed.process_cwd === join(baseline.package_root, "host-service"),
    "host_qualification", "running_package_path", "Running Host cwd/package does not match the retained active root.");
  }
  requireValue(observed.service_definition_sha256 === definitionDigest,
    "host_qualification", "service_definition", "Service definition differs from the receipt-bound target.");
  return { passed: true, pid: observed.pid, port: observed.port, version, runtime_identity_digest: runtimeIdentityDigest, service_definition_sha256: definitionDigest };
}

export function qualifyContinuitySessions(expected, observed, restoreResult, { requireRestore = true, path = null, operationId = null } = {}) {
  compareContinuityIdentities(expected, observed, { path, operationId });
  requireValue(Array.isArray(expected) && Array.isArray(observed), "session_qualification", "roster_missing", "Session qualification requires both exact live Sessions.");
  if (requireRestore) {
    qualifyContinuityRestoreResult(expected, restoreResult);
  }
  const observedIds = observed.map((row) => row.session_id);
  requireValue(new Set(observedIds).size === observedIds.length, "session_qualification", "duplicate_runtime", "Duplicate live Session identity.");
  requireValue(observed.length === expected.length, "session_qualification", "roster_changed", "Current live Sessions differ from the freshly retained live Sessions.");
  for (const before of expected) {
    const after = observed.find((row) => row.session_id === before.session_id);
    requireValue(after, "session_qualification", "session_missing", `Session ${before.session_id} is missing.`);
    requireValue(!after.observation_error, "session_qualification", after.observation_error || "session_observation",
      `Session ${before.session_id} runtime/history observation failed.`);
    requireValue(after.alive === true && after.ready === true &&
      hasCompleteContinuityResumeIdentity(withCurrentProviderConversationEvidence(before, after)),
      "session_qualification", "runtime_not_ready", `Session ${before.session_id} has no ready resumed provider runtime.`);
    if (requireRestore) {
      const restored = restoreResult.restored.find((row) => row.session_id === before.session_id);
      requireValue(restored?.restored_as_runtime === true && restored.prompt_replay === false,
        "session_qualification", "runtime_restore_unproven", `Session ${before.session_id} was not restored without prompt replay.`);
    }
    requireValue(Array.isArray(before.history_anchors) && Array.isArray(after.history_anchors),
      "session_qualification", "history_missing", `Session ${before.session_id} history proof is missing.`);
    for (const anchor of before.history_anchors) {
      requireValue(after.history_anchors.some((row) => row.event_id === anchor.event_id && row.sha256 === anchor.sha256),
        "session_qualification", "history_anchor_changed", `Session ${before.session_id} lost or changed a committed history anchor.`);
    }
  }
  return { passed: true, expected_count: expected.length, session_ids: expected.map((row) => row.session_id), prompt_replay: false, restore_required: requireRestore };
}

export function qualifyContinuityRestoreResult(expected, restoreResult) {
  requireValue(Array.isArray(expected), "session_qualification", "roster_missing",
    "Session restore qualification requires the exact source Sessions.");
  requireValue(restoreResult && Array.isArray(restoreResult.restored) &&
    Array.isArray(restoreResult.failed) && Array.isArray(restoreResult.skipped),
  "session_qualification", "restore_result_missing", "Consumed state has no complete Session restore result.");
  const expectedIds = new Set(expected.map((row) => row.session_id));
  const unresolvedSkipped = restoreResult.skipped.filter((row) =>
    expectedIds.has(row.session_id) || row.reason !== "not_live_or_ready_before_restart");
  requireValue(restoreResult.failed.length === 0 && unresolvedSkipped.length === 0,
    "session_qualification", "restore_incomplete", "Session restore contains unresolved failed or skipped Sessions.");
  for (const before of expected) {
    const restored = restoreResult.restored.find((row) => row.session_id === before.session_id);
    requireValue(restored?.restored_as_runtime === true && restored.prompt_replay === false,
      "session_qualification", "runtime_restore_unproven", `Session ${before.session_id} was not restored without prompt replay.`);
  }
  return { passed: true, expected_count: expected.length };
}

export function qualifyContinuityTunnel(expected, observed) {
  const expectedDeviceId = expected?.device_id ?? null;
  const observedDeviceId = observed?.device_id ?? null;
  requireValue(expected?.origin && observed?.origin === expected.origin && observedDeviceId === expectedDeviceId,
    "tunnel_qualification", "route_identity", "Existing authenticated Host route identity changed.");
  requireValue(observed.authenticated === true && observed.http_status === 200 && observed.operation_id === expected.operation_id,
    "tunnel_qualification", "authenticated_path", "The existing authenticated user route has not qualified for this operation.");
  return { passed: true, ...observed };
}

// Internal single-restart marker. This is not a new public Oysterun command.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, path, operationId, ...extra] = process.argv.slice(2);
  if (action !== "mark-restart" || !path || !operationId || extra.length) {
    throw new Error("Usage: lifecycle-continuity.mjs mark-restart <absolute-receipt> <operation-id>");
  }
  recordContinuityRestartAttempt(path, operationId);
}
