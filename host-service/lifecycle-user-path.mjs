import { resolveLifecycleStorageReference } from "./storage-layout.mjs";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { readContinuity, writeContinuityAtomic } from "./lifecycle-continuity.mjs";

// Ordinary Dashboard authentication supplements a completed transaction. Keep
// this evidence separate so it cannot race a runner's receipt/projection write,
// reacquire mutation authority, or compare today's roster with an old snapshot.
export function readContinuityUserPath(path, receipt) {
  const expected = receipt.user_path_verification;
  if (!expected || expected.status === "verified") return expected || null;
  if (!path) return expected;
  path = resolveLifecycleStorageReference(path);
  const evidencePath = `${path}.user-path`;
  try {
    if (!existsSync(evidencePath)) return expected;
    const stat = lstatSync(evidencePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) return expected;
    const proof = JSON.parse(readFileSync(evidencePath, "utf8"));
    if (proof.operation_id === receipt.operation_id && proof.baseline_digest === receipt.baseline_digest &&
        proof.origin === expected.origin && proof.pid === expected.pid &&
        proof.status === "verified" && Number.isFinite(Date.parse(proof.observed_at))) return proof;
  } catch { /* Missing supplementary evidence does not reopen a transaction. */ }
  return expected;
}

export function recordContinuityUserPath(path, operationId, { origin, pid, observed_at }) {
  path = resolveLifecycleStorageReference(path);
  const receipt = readContinuity(path, operationId);
  const expected = readContinuityUserPath(path, receipt);
  if (!["COMMITTED", "CLEANED", "ROLLED_BACK_HEALTHY", "TARGET_RETAINED"].includes(receipt.state) ||
      !receipt.snapshot_replay_retired_at || expected?.status !== "pending" ||
      expected.origin !== origin || expected.pid !== pid || !Number.isFinite(Date.parse(observed_at))) return false;
  writeContinuityAtomic(`${path}.user-path`, {
    operation_id: operationId, baseline_digest: receipt.baseline_digest,
    status: "verified", origin, pid, observed_at,
  });
  return true;
}
