import { writeAtomicTextFile } from "../atomic-file.mjs";
import { readFileSync } from "node:fs";

function atomicWrite(path, payload) { writeAtomicTextFile(path, payload); }

const DAY_MS = 24 * 60 * 60 * 1000;
// P616 (Owner 2026-11-22, option A and the team design in the P616 proposal
// "用量回報暫存區"): only these Cloud answers are final for a usage sample. The
// counter one means Cloud already counted more for that connection, so dropping
// the sample loses nothing; the path ones can never be accepted. Every other
// failure (5xx, network, timeout, 409 route not healthy, 401/403, 429) stays
// retryable with backoff for at most RETRY_MAX_AGE_MS.
export const PERMANENT_USAGE_REFUSAL_CODES = Object.freeze(new Set([
  "connectivity_transport_usage_counter_regressed",
  "connectivity_transport_usage_path_not_allowed",
  "connectivity_transport_usage_path_changed",
]));
export const RETRY_MAX_AGE_MS = 7 * DAY_MS;
const RETRY_BASE_DELAY_MS = 60_000;
const RETRY_MAX_DELAY_MS = 60 * 60_000;
// Permanent refusals are evicted in batches, so one summary record covers many.
const EVICTION_BATCH = 50;

export function isPermanentUsageRefusal(errorCode) {
  return PERMANENT_USAGE_REFUSAL_CODES.has(errorCode);
}

export function usageRetryDelayMs(attemptCount) {
  return Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attemptCount - 1));
}

const isPermanent = (entry) => entry.state === "terminal" && isPermanentUsageRefusal(entry.error_code);
const timeOf = (entry) =>
  Date.parse(entry.last_failure_at || entry.first_failure_at || "") || 0;

// Live and stored direct-path usage reports, at most maxEntries plus maxPending
// waiting for a slot. States: reserved (a live report is being sent), retryable
// (send again at next_permitted_attempt_at, until RETRY_MAX_AGE_MS after the first
// failure), terminal (a permanent refusal, kept as evidence until its slot is
// needed), pending_capacity (waiting for a slot).
export class TransportUsageCircuitStore {
  constructor({ path = null, maxEntries = 500, maxPending = 500, onEvidence = null,
    primaryWrite = atomicWrite, fallbackWrite = atomicWrite, now = Date.now } = {}) {
    this.path = path;
    this.maxEntries = maxEntries;
    this.maxPending = maxPending;
    this.onEvidence = onEvidence;
    this.primaryWrite = primaryWrite;
    this.fallbackWrite = fallbackWrite;
    this.now = now;
    this.entries = new Map();
    this.pending = new Map();
    this.full = false;
    if (path) this.load(path);
  }

  load(path) {
    let payload = null;
    for (const candidate of [path, `${path}.failsafe`]) {
      try {
        payload = JSON.parse(readFileSync(candidate, "utf8"));
        break;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    if (!payload) return;
    const nowIso = new Date(this.now()).toISOString();
    let migrated = false;
    for (const entry of payload.entries || []) {
      // Before P616 every refusal stayed "terminal" and a run out of retries stayed
      // "exhausted" forever; a "reserved" entry lost its sender when the Host stopped.
      // Only a permanent refusal stays terminal; the others are retried by age.
      if (entry.state === "terminal" && isPermanent(entry)) {
        this.entries.set(entry.identity, entry);
      } else if (["terminal", "exhausted", "reserved", "reconciliation_ready"].includes(entry.state)) {
        this.entries.set(entry.identity, Object.freeze({
          ...entry,
          state: "retryable",
          terminal_disposition: "pending_retry",
          first_failure_at: entry.first_failure_at || nowIso,
          next_permitted_attempt_at: nowIso,
        }));
        migrated = true;
      } else {
        this.entries.set(entry.identity, entry);
      }
    }
    for (const entry of payload.pending || []) this.pending.set(entry.identity, entry);
    // The "repair" overflow receipt of the earlier store had no repair path; its count
    // is reported once and not kept.
    if (payload.overflow) {
      this.emitStoreEvent("transport_usage_store_dropped", {
        reason: "earlier_overflow_not_sent",
        count: Number(payload.overflow.overflow_count || 0),
      });
      migrated = true;
    }
    const expired = this.expireRetries();
    if (migrated && !expired) this.persist(null);
  }

  get(identity) { return this.entries.get(identity) || this.pending.get(identity) || null; }

  reserve(entry) {
    if (!this.entries.has(entry.identity) && this.entries.size >= this.maxEntries) {
      this.evictPermanent(Math.max(1, Math.min(EVICTION_BATCH, this.entries.size)));
    }
    if (!this.entries.has(entry.identity) && this.entries.size >= this.maxEntries) {
      if (!this.pending.has(entry.identity) && this.pending.size >= this.maxPending) {
        this.setFull(true);
        this.evidence("transport_usage_store_full_refused", entry);
        return false;
      }
      const pendingEntry = Object.freeze({
        ...entry,
        state: "pending_capacity",
        terminal_disposition: "pending_reconciliation",
      });
      const previousPending = this.pending.get(entry.identity) || null;
      this.pending.set(entry.identity, pendingEntry);
      if (!this.persist(pendingEntry)) {
        if (previousPending) this.pending.set(entry.identity, previousPending);
        else this.pending.delete(entry.identity);
      }
      this.evidence("transport_usage_circuit_capacity_refused", entry);
      return false;
    }
    return this.set(entry);
  }

  // Removes up to `limit` of the oldest permanent refusals, never a retryable or live
  // report, moves waiting reports into the freed slots, and writes one summary.
  evictPermanent(limit) {
    const victims = [...this.entries.values()].filter(isPermanent)
      .sort((a, b) => timeOf(a) - timeOf(b)).slice(0, limit);
    if (victims.length === 0) return 0;
    for (const victim of victims) this.entries.delete(victim.identity);
    this.promotePending(victims.length - 1);
    this.persist(null);
    this.emitDropSummary("evicted_permanent_refusal", victims);
    return victims.length;
  }

  // Retryable reports whose first failure is older than RETRY_MAX_AGE_MS are dropped.
  expireRetries() {
    const cutoff = this.now() - RETRY_MAX_AGE_MS;
    const expired = [...this.entries.values()].filter(
      (entry) => entry.state === "retryable" && Date.parse(entry.first_failure_at || "") < cutoff
    );
    if (expired.length === 0) return 0;
    for (const entry of expired) this.entries.delete(entry.identity);
    this.promotePending(expired.length);
    this.persist(null);
    this.emitDropSummary("retry_expired", expired);
    return expired.length;
  }

  promotePending(slots) {
    const nowIso = new Date(this.now()).toISOString();
    for (let index = 0; index < slots; index += 1) {
      const promoted = this.pending.entries().next().value;
      if (!promoted) break;
      const [identity, entry] = promoted;
      this.pending.delete(identity);
      this.entries.set(identity, Object.freeze({
        ...entry,
        state: "retryable",
        terminal_disposition: "pending_retry",
        first_failure_at: entry.first_failure_at || nowIso,
        next_permitted_attempt_at: nowIso,
      }));
    }
    if (this.pending.size < this.maxPending) this.setFull(false);
  }

  // A transient failure: send again after a growing delay.
  markRetryable(identity, failure = {}) {
    const previous = this.entries.get(identity);
    if (!previous) return false;
    const nowIso = new Date(this.now()).toISOString();
    const attemptCount = Number(previous.attempt_count || 0) + 1;
    return this.set({
      ...previous,
      ...failure,
      state: "retryable",
      terminal_disposition: "pending_retry",
      attempt_count: attemptCount,
      first_failure_at: previous.first_failure_at || nowIso,
      last_failure_at: nowIso,
      next_permitted_attempt_at: new Date(this.now() + usageRetryDelayMs(attemptCount)).toISOString(),
    });
  }

  isRetryDue(entry) {
    return entry?.state === "retryable" && Date.parse(entry.next_permitted_attempt_at || "") <= this.now();
  }

  dueRetries(limit) {
    return [...this.entries.values()].filter((entry) => entry.reconciliation && this.isRetryDue(entry))
      .sort((a, b) => Date.parse(a.next_permitted_attempt_at) - Date.parse(b.next_permitted_attempt_at))
      .slice(0, limit);
  }

  // Takes a due stored report for sending; null when it is not due or was taken.
  claimReconciliation(identity) {
    const entry = this.entries.get(identity);
    if (!this.isRetryDue(entry)) return null;
    const reserved = Object.freeze({ ...entry, state: "reserved" });
    this.entries.set(identity, reserved);
    if (!this.persist(reserved)) {
      this.entries.set(identity, entry);
      return null;
    }
    return reserved;
  }

  set(entry) {
    const previous = this.entries.get(entry.identity) || null;
    this.entries.set(entry.identity, Object.freeze({ ...entry }));
    if (this.persist(entry)) return true;
    if (previous) this.entries.set(entry.identity, previous);
    else this.entries.delete(entry.identity);
    return false;
  }

  delete(identity) {
    const previous = this.entries.get(identity);
    if (!previous) return true;
    this.entries.delete(identity);
    const pendingBefore = new Map(this.pending);
    this.promotePending(1);
    if (this.persist(null)) return true;
    for (const promotedIdentity of pendingBefore.keys()) {
      if (!this.pending.has(promotedIdentity)) this.entries.delete(promotedIdentity);
    }
    this.pending = pendingBefore;
    this.entries.set(identity, previous);
    return false;
  }

  // One line per change between "full" and "has room", not one per refused report.
  setFull(full) {
    if (this.full === full) return;
    this.full = full;
    this.emitStoreEvent(full ? "transport_usage_store_full" : "transport_usage_store_available", {
      entries: this.entries.size,
      pending: this.pending.size,
    });
  }

  emitDropSummary(reason, dropped) {
    const byErrorCode = {};
    for (const entry of dropped) {
      const code = entry.error_code || entry.state || "unknown";
      byErrorCode[code] = (byErrorCode[code] || 0) + 1;
    }
    const times = dropped.map(timeOf).filter(Boolean).sort((a, b) => a - b);
    this.emitStoreEvent("transport_usage_store_dropped", {
      reason,
      count: dropped.length,
      by_error_code: byErrorCode,
      oldest_failure_at: times.length ? new Date(times[0]).toISOString() : null,
      newest_failure_at: times.length ? new Date(times.at(-1)).toISOString() : null,
    });
  }

  emitStoreEvent(event, fields) {
    this.onEvidence?.({ event, error_code: event, store_event: true, ...fields });
  }

  evidence(event, entry) {
    this.onEvidence?.({
      event,
      circuit_identity_hash: entry?.identity || "unknown",
      terminal_disposition: entry?.terminal_disposition || "unknown",
      error_code: event,
      sample_digest: entry?.sample_digest || "unknown",
      accounting_sample_count: Number(entry?.accounting_sample_count || 0),
    });
  }

  persist(entry) {
    if (!this.path) return true;
    const payload = `${JSON.stringify({
      entries: [...this.entries.values()],
      pending: [...this.pending.values()],
    })}\n`;
    try {
      this.primaryWrite(this.path, payload);
      return true;
    } catch {
      try {
        this.fallbackWrite(`${this.path}.failsafe`, payload);
        this.evidence("transport_usage_circuit_primary_persist_failed", entry);
        return true;
      } catch {
        this.evidence("transport_usage_circuit_persist_failed", entry);
        return false;
      }
    }
  }
}
