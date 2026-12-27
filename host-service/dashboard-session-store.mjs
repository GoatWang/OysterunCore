import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { writeAtomicJsonFile } from "./atomic-file.mjs";

export const DASHBOARD_RESTART_RECOVERY_WINDOW_MS = 10 * 60 * 1000;
// P751 (Q1=A): 30-day inactivity expiry with sliding renewal and throttled disk writes.
export const DASHBOARD_SESSION_INACTIVITY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const DASHBOARD_SESSION_RENEWAL_PERSIST_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const DASHBOARD_SESSION_STORE_FILE = "dashboard-session-hashes.json";

export function dashboardSessionHash(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

export function releaseRestartGateAndActivateDashboardSessions({
  releaseRestartGate,
  activateRecovered,
  readyAtMs,
}) {
  // Both operations are synchronous in the listen callback. Releasing the
  // gate makes /auth/restart-status ready; only then may an old login work.
  const loginGateRelease = releaseRestartGate();
  const recoveredDashboardSessions = activateRecovered({ readyAtMs });
  return { loginGateRelease, recoveredDashboardSessions };
}

export class DashboardSessionStore {
  constructor({
    configDir,
    now = () => Date.now(),
    log = console,
    inactivityTtlMs = DASHBOARD_SESSION_INACTIVITY_TTL_MS,
    renewalPersistIntervalMs = DASHBOARD_SESSION_RENEWAL_PERSIST_INTERVAL_MS,
    // P848 §2.4.3: Trusted local/browser sessions retain their full 30-day sliding
    // window across Host restarts and OS reboots (no 10-minute post-restart eviction).
    // Callers may still pass an explicit positive integer window for legacy/unit checks.
    restartRecoveryWindowMs = null,
  } = {}) {
    if (!configDir) throw new Error("Dashboard session store configDir is required");
    if (!Number.isInteger(inactivityTtlMs) || inactivityTtlMs <= 0) {
      throw new Error("Dashboard session inactivityTtlMs must be a positive integer");
    }
    if (!Number.isInteger(renewalPersistIntervalMs) || renewalPersistIntervalMs < 0) {
      throw new Error("Dashboard session renewalPersistIntervalMs must be a non-negative integer");
    }
    if (
      restartRecoveryWindowMs !== null &&
      (!Number.isInteger(restartRecoveryWindowMs) || restartRecoveryWindowMs <= 0)
    ) {
      throw new Error("Dashboard session restartRecoveryWindowMs must be null or a positive integer");
    }
    this.path = join(configDir, DASHBOARD_SESSION_STORE_FILE);
    this.now = now;
    this.log = log;
    this.inactivityTtlMs = inactivityTtlMs;
    this.renewalPersistIntervalMs = renewalPersistIntervalMs;
    this.restartRecoveryWindowMs = restartRecoveryWindowMs;
    this.active = new Map();
    this.recovered = new Map();
    this.expiredRecovery = new Set();
    this.expiredInactivity = new Set();
    this.pending = this.#readPersisted();
  }

  #readPersisted() {
    if (!existsSync(this.path)) return new Map();
    const stat = lstatSync(this.path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
      throw new Error("Dashboard session hash store must be one private regular file");
    }
    const parsed = JSON.parse(readFileSync(this.path, "utf8"));
    const rows = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    const now = this.now();
    return new Map(rows.flatMap((row) => {
      if (!/^[a-f0-9]{64}$/.test(row?.hash) || !Number.isInteger(row?.issued_at_ms) || row.issued_at_ms < 0) {
        return [];
      }
      const hasPersistedExpiry = Number.isInteger(row.expires_at_ms) && row.expires_at_ms >= 0;
      // P751 (Q3=A): legacy pre-P751 rows without expires_at_ms receive a 30-day grace
      // window starting at upgrade time; active use during grace upgrades them seamlessly.
      const legacyGrace = hasPersistedExpiry ? row.legacy_grace === true : true;
      const lastActiveAtMs = Number.isInteger(row.last_active_at_ms) && row.last_active_at_ms >= 0
        ? row.last_active_at_ms
        : row.issued_at_ms;
      const expiresAtMs = hasPersistedExpiry
        ? row.expires_at_ms
        : now + this.inactivityTtlMs;
      return [[row.hash, {
        issuedAtMs: row.issued_at_ms,
        lastActiveAtMs,
        expiresAtMs,
        persistedExpiresAtMs: hasPersistedExpiry ? row.expires_at_ms : null,
        ...(legacyGrace ? { legacyGrace: true } : {}),
        ...(typeof row.source === "string" && row.source ? { source: row.source } : {}),
        ...(typeof row.user_id === "string" && row.user_id ? { userId: row.user_id } : {}),
        ...(typeof row.credential_id === "string" && row.credential_id ? { credentialId: row.credential_id } : {}),
        ...(typeof row.approved_by_credential_id === "string" && row.approved_by_credential_id
          ? { approvedByCredentialId: row.approved_by_credential_id }
          : {}),
        ...(typeof row.browser_label === "string" && row.browser_label ? { browserLabel: row.browser_label } : {}),
        ...(Number.isInteger(row.recovery_expires_at_ms)
          ? { recoveryExpiresAtMs: row.recovery_expires_at_ms }
          : {}),
      }]];
    }));
  }

  activateRecovered({ readyAtMs = this.now() } = {}) {
    const windowExpiresAtMs =
      this.restartRecoveryWindowMs !== null ? readyAtMs + this.restartRecoveryWindowMs : null;
    for (const [hash, record] of this.pending) {
      if (Number.isInteger(record.expiresAtMs) && readyAtMs >= record.expiresAtMs) {
        continue;
      }
      // P848 §2.4.3 & P751: Persisted sessions keep their full 30-day sliding window
      // across Host restarts and OS reboots unless an explicit shorter recovery window
      // was configured.
      const recoveryExpiresAtMs =
        record.legacyGrace === true || windowExpiresAtMs === null
          ? record.expiresAtMs
          : Number.isInteger(record.recoveryExpiresAtMs)
            ? record.recoveryExpiresAtMs
            : windowExpiresAtMs;
      if (readyAtMs < recoveryExpiresAtMs) {
        this.recovered.set(hash, {
          ...record,
          persistedExpiresAtMs: record.expiresAtMs,
          recoveryExpiresAtMs,
        });
      }
    }
    this.pending.clear();
    this.#persist();
    return {
      count: this.recovered.size,
      readyAtMs,
      expiresAtMs: windowExpiresAtMs ?? readyAtMs + this.inactivityTtlMs,
    };
  }

  get(token, { touch = true } = {}) {
    const now = this.now();
    const active = this.active.get(token);
    if (active) {
      if (Number.isInteger(active.expiresAtMs) && now >= active.expiresAtMs) {
        const hash = dashboardSessionHash(token);
        this.active.delete(token);
        this.expiredInactivity.add(hash);
        this.#persist();
        return undefined;
      }
      if (touch) {
        const nextExpiresAtMs = now + this.inactivityTtlMs;
        const wasLegacy = active.legacyGrace === true;
        active.lastActiveAtMs = now;
        active.expiresAtMs = nextExpiresAtMs;
        if (wasLegacy) {
          delete active.legacyGrace;
          active.persistedExpiresAtMs = nextExpiresAtMs;
          this.#persist();
        } else if (
          !Number.isInteger(active.persistedExpiresAtMs) ||
          nextExpiresAtMs - active.persistedExpiresAtMs >= this.renewalPersistIntervalMs
        ) {
          active.persistedExpiresAtMs = nextExpiresAtMs;
          this.#persist();
        }
      }
      return active;
    }
    const hash = dashboardSessionHash(token);
    const recovered = this.recovered.get(hash);
    if (!recovered) return undefined;
    if (Number.isInteger(recovered.expiresAtMs) && now >= recovered.expiresAtMs) {
      this.recovered.delete(hash);
      this.expiredInactivity.add(hash);
      this.#persist();
      return undefined;
    }
    if (now >= recovered.recoveryExpiresAtMs) {
      this.recovered.delete(hash);
      this.expiredRecovery.add(hash);
      this.#persist();
      return undefined;
    }
    if (!touch) return recovered;
    // A returned user is active in this Host generation. Promotion lets the
    // immediately following restart grant a fresh window, while an unused
    // old hash keeps its original deadline across repeated restarts.
    // P751 (Q3=A): active use during legacy grace also upgrades the token seamlessly.
    const nextExpiresAtMs = now + this.inactivityTtlMs;
    const upgradedFromLegacy = recovered.legacyGrace === true;
    this.recovered.delete(hash);
    const promoted = {
      issuedAtMs: recovered.issuedAtMs,
      lastActiveAtMs: now,
      expiresAtMs: nextExpiresAtMs,
      persistedExpiresAtMs: nextExpiresAtMs,
      ...(recovered.source ? { source: recovered.source } : {}),
      ...(recovered.userId ? { userId: recovered.userId } : {}),
      ...(recovered.credentialId ? { credentialId: recovered.credentialId } : {}),
      ...(recovered.approvedByCredentialId ? { approvedByCredentialId: recovered.approvedByCredentialId } : {}),
      ...(recovered.browserLabel ? { browserLabel: recovered.browserLabel } : {}),
    };
    this.active.set(token, promoted);
    this.#persist();
    this.log.info?.(
      upgradedFromLegacy
        ? `[dashboard] Upgraded legacy login ${hash.slice(0, 12)}… to 30-day sliding expiry`
        : `[dashboard] Restored pre-restart login ${hash.slice(0, 12)}…`
    );
    return promoted;
  }

  set(token, record) {
    const now = this.now();
    const hash = dashboardSessionHash(token);
    this.expiredRecovery.delete(hash);
    this.expiredInactivity.delete(hash);
    const lastActiveAtMs = Number.isInteger(record?.lastActiveAtMs) && record.lastActiveAtMs >= 0
      ? record.lastActiveAtMs
      : now;
    const expiresAtMs = Number.isInteger(record?.expiresAtMs) && record.expiresAtMs >= 0
      ? record.expiresAtMs
      : lastActiveAtMs + this.inactivityTtlMs;
    const stored = {
      ...record,
      lastActiveAtMs,
      expiresAtMs,
      persistedExpiresAtMs: expiresAtMs,
    };
    this.active.set(token, stored);
    this.#persist();
    return this;
  }

  delete(token) {
    const hash = dashboardSessionHash(token);
    this.expiredRecovery.delete(hash);
    this.expiredInactivity.delete(hash);
    const deleted = this.active.delete(token) || this.recovered.delete(hash) || this.pending.delete(hash);
    if (deleted) {
      this.log.info?.(`[dashboard] Revoked login ${hash.slice(0, 12)}…`);
      this.#persist();
    }
    return deleted;
  }

  // P744: whether the Dashboard sign-in with this hash still exists (a website sign-in bound to it depends on it).
  hasHash(hash) {
    const now = this.now();
    for (const [token, record] of this.active.entries()) {
      if (dashboardSessionHash(token) === hash) {
        return !Number.isInteger(record.expiresAtMs) || now < record.expiresAtMs;
      }
    }
    const pending = this.pending.get(hash);
    if (pending) {
      return !Number.isInteger(pending.expiresAtMs) || now < pending.expiresAtMs;
    }
    const recovered = this.recovered.get(hash);
    if (!recovered) return false;
    if (Number.isInteger(recovered.expiresAtMs) && now >= recovered.expiresAtMs) return false;
    return now < recovered.recoveryExpiresAtMs;
  }

  clear() {
    const revokedHashes = new Set();
    for (const token of this.active.keys()) {
      revokedHashes.add(dashboardSessionHash(token));
    }
    for (const hash of this.recovered.keys()) {
      revokedHashes.add(hash);
    }
    for (const hash of this.pending.keys()) {
      revokedHashes.add(hash);
    }
    this.active.clear();
    this.recovered.clear();
    this.pending.clear();
    this.expiredRecovery.clear();
    this.expiredInactivity.clear();
    rmSync(this.path, { force: true });
    return { count: revokedHashes.size, revokedHashes: [...revokedHashes] };
  }

  revokeBySource(source) {
    if (!source) return 0;
    let revoked = 0;
    for (const [token, record] of [...this.active.entries()]) {
      if (record?.source === source) {
        const hash = dashboardSessionHash(token);
        this.active.delete(token);
        this.expiredRecovery.delete(hash);
        this.expiredInactivity.delete(hash);
        revoked += 1;
      }
    }
    for (const [hash, record] of [...this.recovered.entries()]) {
      if (record?.source === source) {
        this.recovered.delete(hash);
        this.expiredRecovery.delete(hash);
        this.expiredInactivity.delete(hash);
        revoked += 1;
      }
    }
    for (const [hash, record] of [...this.pending.entries()]) {
      if (record?.source === source) {
        this.pending.delete(hash);
        this.expiredRecovery.delete(hash);
        this.expiredInactivity.delete(hash);
        revoked += 1;
      }
    }
    if (revoked > 0) {
      this.log.info?.(`[dashboard] Revoked ${revoked} ${source}-sourced dashboard session(s)`);
      this.#persist();
    }
    return revoked;
  }

  // P851 §2.5: Credential-to-session revocation lineage — atomically revokes every
  // direct and descendant session (including phone-approved browsers) bound to credentialId.
  revokeByCredentialId(credentialId) {
    if (!credentialId) return { count: 0, revokedTokens: [], revokedHashes: [] };
    const revokedTokens = [];
    const revokedHashes = [];
    const matches = (record) =>
      record?.credentialId === credentialId || record?.approvedByCredentialId === credentialId;

    for (const [token, record] of [...this.active.entries()]) {
      if (matches(record)) {
        const hash = dashboardSessionHash(token);
        this.active.delete(token);
        this.expiredRecovery.delete(hash);
        this.expiredInactivity.delete(hash);
        revokedTokens.push(token);
        revokedHashes.push(hash);
      }
    }
    for (const [hash, record] of [...this.recovered.entries()]) {
      if (matches(record)) {
        this.recovered.delete(hash);
        this.expiredRecovery.delete(hash);
        this.expiredInactivity.delete(hash);
        revokedHashes.push(hash);
      }
    }
    for (const [hash, record] of [...this.pending.entries()]) {
      if (matches(record)) {
        this.pending.delete(hash);
        this.expiredRecovery.delete(hash);
        this.expiredInactivity.delete(hash);
        revokedHashes.push(hash);
      }
    }
    if (revokedHashes.length > 0) {
      this.log.info?.(
        `[dashboard] Revoked ${revokedHashes.length} dashboard session(s) for credential ${credentialId}`
      );
      this.#persist();
    }
    return { count: revokedHashes.length, revokedTokens, revokedHashes };
  }

  summarizeByCredentialId() {
    const now = this.now();
    const map = new Map();
    const recordSession = (hash, rec) => {
      if (Number.isInteger(rec?.expiresAtMs) && now >= rec.expiresAtMs) return;
      const cid = rec?.credentialId || rec?.approvedByCredentialId;
      if (!cid) return;
      let entry = map.get(cid);
      if (!entry) {
        entry = { active_sessions: 0, derived_browser_sessions: [] };
        map.set(cid, entry);
      }
      entry.active_sessions += 1;
      if (rec?.source === "phone_approval") {
        entry.derived_browser_sessions.push({
          session_hash_prefix: hash.slice(0, 12),
          browser_label: rec.browserLabel || "Web Browser",
          issued_at: new Date(rec.issuedAtMs || now).toISOString(),
          last_active_at: new Date(rec.lastActiveAtMs || rec.issuedAtMs || now).toISOString(),
        });
      }
    };
    for (const [token, rec] of this.active.entries()) {
      recordSession(dashboardSessionHash(token), rec);
    }
    for (const [hash, rec] of this.recovered.entries()) {
      recordSession(hash, rec);
    }
    return map;
  }

  wasInactivityExpired(token) {
    if (!token) return false;
    const hash = dashboardSessionHash(token);
    if (this.expiredInactivity.has(hash)) return true;
    const now = this.now();
    const active = this.active.get(token);
    if (active && Number.isInteger(active.expiresAtMs) && now >= active.expiresAtMs) {
      this.active.delete(token);
      this.expiredInactivity.add(hash);
      this.#persist();
      return true;
    }
    const recovered = this.recovered.get(hash);
    if (recovered && Number.isInteger(recovered.expiresAtMs) && now >= recovered.expiresAtMs) {
      this.recovered.delete(hash);
      this.expiredInactivity.add(hash);
      this.#persist();
      return true;
    }
    return false;
  }

  wasRestartRecoveryExpired(token) {
    if (!token) return false;
    if (this.wasInactivityExpired(token)) return false;
    const hash = dashboardSessionHash(token);
    if (this.expiredRecovery.has(hash)) return true;
    const recovered = this.recovered.get(hash);
    if (!recovered || this.now() < recovered.recoveryExpiresAtMs) return false;
    // /auth/status runs this diagnostic preflight before the ordinary session
    // lookup. Mark the deadline here so the first return gets the specific
    // expiry response before the browser discards its only correlating token.
    this.recovered.delete(hash);
    this.expiredRecovery.add(hash);
    this.#persist();
    return true;
  }

  #persist() {
    const sessions = new Map();
    for (const [token, record] of this.active) sessions.set(dashboardSessionHash(token), record);
    for (const [hash, record] of this.recovered) sessions.set(hash, record);
    for (const [hash, record] of this.pending) sessions.set(hash, record);
    if (!sessions.size) {
      rmSync(this.path, { force: true });
      return;
    }
    writeAtomicJsonFile(this.path, {
      schema: "oysterun.dashboard_session_hashes.v1",
      sessions: [...sessions].map(([hash, record]) => ({
        hash,
        issued_at_ms: record.issuedAtMs,
        ...(Number.isInteger(record.lastActiveAtMs)
          ? { last_active_at_ms: record.lastActiveAtMs }
          : {}),
        ...(Number.isInteger(record.expiresAtMs)
          ? { expires_at_ms: record.expiresAtMs }
          : {}),
        ...(record.legacyGrace === true ? { legacy_grace: true } : {}),
        ...(record.source ? { source: record.source } : {}),
        ...(record.userId ? { user_id: record.userId } : {}),
        ...(record.credentialId ? { credential_id: record.credentialId } : {}),
        ...(record.approvedByCredentialId
          ? { approved_by_credential_id: record.approvedByCredentialId }
          : {}),
        ...(record.browserLabel ? { browser_label: record.browserLabel } : {}),
        ...(Number.isInteger(record.recoveryExpiresAtMs)
          ? { recovery_expires_at_ms: record.recoveryExpiresAtMs }
          : {}),
      })),
    });
  }
}
