import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function atomicWrite(path, payload) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, payload, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, path);
}

export class TransportUsageCircuitStore {
  constructor({ path = null, maxEntries = 500, maxPending = 500, onEvidence = null,
    primaryWrite = atomicWrite, fallbackWrite = atomicWrite } = {}) {
    this.path = path;
    this.maxEntries = maxEntries;
    this.maxPending = maxPending;
    this.onEvidence = onEvidence;
    this.primaryWrite = primaryWrite;
    this.fallbackWrite = fallbackWrite;
    this.entries = new Map();
    this.pending = new Map();
    this.overflow = null;
    if (path) this.load(path);
  }

  load(path) {
    for (const candidate of [path, `${path}.failsafe`]) {
      try {
        const payload = JSON.parse(readFileSync(candidate, "utf8"));
        for (const entry of payload.entries || []) this.entries.set(entry.identity, entry);
        for (const entry of payload.pending || []) this.pending.set(entry.identity, entry);
        this.overflow = payload.overflow || null;
        return;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }

  get(identity) { return this.entries.get(identity) || this.pending.get(identity) || null; }

  reserve(entry) {
    if (!this.entries.has(entry.identity) && this.entries.size >= this.maxEntries) {
      if (!this.pending.has(entry.identity) && this.pending.size >= this.maxPending) {
        this.overflow = {
          state: "repair_required",
          terminal_disposition: "pending_repair_binding",
          overflow_count: Math.min(
            Number.MAX_SAFE_INTEGER,
            Number(this.overflow?.overflow_count || 0) + 1
          ),
          latest_sample_digest: entry.sample_digest,
          accounting_sample_count: Math.min(
            Number.MAX_SAFE_INTEGER,
            Number(this.overflow?.accounting_sample_count || 0) +
              Number(entry.accounting_sample_count || 0)
          ),
        };
        this.persist(entry);
        this.evidence("transport_usage_pending_capacity_repair_required", entry);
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

  claimReconciliation(identity) {
    const entry = this.entries.get(identity);
    if (entry?.state !== "reconciliation_ready") return null;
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
    const promoted = this.pending.entries().next().value;
    if (promoted) {
      const [pendingIdentity, pendingEntry] = promoted;
      this.pending.delete(pendingIdentity);
      this.entries.set(pendingIdentity, Object.freeze({
        ...pendingEntry,
        state: "reconciliation_ready",
        terminal_disposition: "pending_reconciliation",
      }));
    }
    if (this.persist(null)) return true;
    if (promoted) {
      this.entries.delete(promoted[0]);
      this.pending.set(promoted[0], promoted[1]);
    }
    this.entries.set(identity, previous);
    return false;
  }

  evidence(event, entry) {
    this.onEvidence?.({
      event,
      circuit_identity_hash: entry?.identity || "unknown",
      terminal_disposition: entry?.terminal_disposition || "unknown",
      error_code: event,
      sample_digest: entry?.sample_digest || "unknown",
      accounting_sample_count: Number(entry?.accounting_sample_count || 0),
      repair_binding_required:
        event === "transport_usage_pending_capacity_repair_required"
          ? "required"
          : "not_required",
      overflow_count: Number(this.overflow?.overflow_count || 0),
    });
  }

  persist(entry) {
    if (!this.path) return true;
    const payload = `${JSON.stringify({
      entries: [...this.entries.values()],
      pending: [...this.pending.values()],
      overflow: this.overflow,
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
