// P675 (Owner Q1 A 2026-11-24): a website sign-in (website password, or the
// App's website-view handoff) lasts 30 days and survives a Host restart.
//
// Only SHA-256 hashes of the tokens are written, to one private file in the
// Host config folder (the same checks as dashboard-session-hashes.json). Each
// sign-in remembers the website's access mode and, for a password website, a
// binding of the token to the password of the time, so changing the password
// or the access mode signs everyone out. The binding is a hash of the token
// and the password together: without a token it does not help guess the
// password.
//
// P744 (Manager decision 2026-12-08, Verifier D1): a sign-in that the Owner's normal browser tab gets automatically
// (GET /site-owner-handoff) is bound to the Dashboard sign-in that issued it, by that sign-in's hash, and ends when it
// ends (logout, password change, any revocation). App website-view and password sign-ins keep the P675 contract.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { writeAtomicJsonFile } from "./atomic-file.mjs";

export const WEBSITE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const WEBSITE_SESSION_MAX_AGE_SECONDS = WEBSITE_SESSION_TTL_MS / 1000;
export const WEBSITE_SESSION_STORE_FILE = "website-session-hashes.json";

const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");

export function websiteSessionHash(token) {
  return sha256(`oysterun-website-session\0${String(token || "")}`);
}

function passwordBinding(token, access, password) {
  if (access !== "password") return null;
  const value = typeof password === "string" ? password.trim() : "";
  return value ? sha256(`oysterun-website-password\0${token}\0${value}`) : null;
}

export class WebsiteSessionStore {
  constructor({ configDir, now = () => Date.now(), ttlMs = WEBSITE_SESSION_TTL_MS } = {}) {
    if (!configDir) throw new Error("Website session store configDir is required");
    this.path = join(configDir, WEBSITE_SESSION_STORE_FILE);
    this.now = now;
    this.ttlMs = ttlMs;
    this.sessions = this.#readPersisted();
    if (this.#dropExpired()) this.#persist();
  }

  #readPersisted() {
    if (!existsSync(this.path)) return new Map();
    const stat = lstatSync(this.path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
      throw new Error("Website session hash store must be one private regular file");
    }
    const parsed = JSON.parse(readFileSync(this.path, "utf8"));
    const rows = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    return new Map(rows.flatMap((row) =>
      /^[a-f0-9]{64}$/.test(row?.hash) &&
      typeof row.agent_id === "string" && row.agent_id &&
      typeof row.access === "string" &&
      Number.isInteger(row.issued_at_ms) &&
      Number.isInteger(row.expires_at_ms) &&
      (row.password_binding === null || /^[a-f0-9]{64}$/.test(row.password_binding)) &&
      (row.dashboard_binding === undefined || row.dashboard_binding === null || /^[a-f0-9]{64}$/.test(row.dashboard_binding)) &&
      (row.owner_handoff === undefined || typeof row.owner_handoff === "boolean")
        ? [[row.hash, {
            agentId: row.agent_id,
            access: row.access,
            passwordBinding: row.password_binding,
            dashboardBinding: row.dashboard_binding ?? null,
            ownerHandoff: Boolean(row.owner_handoff || row.dashboard_binding),
            issuedAtMs: row.issued_at_ms,
            expiresAtMs: row.expires_at_ms,
          }]]
        : []));
  }

  #dropExpired() {
    const now = this.now();
    let dropped = false;
    for (const [hash, record] of this.sessions) {
      if (now >= record.expiresAtMs) {
        this.sessions.delete(hash);
        dropped = true;
      }
    }
    return dropped;
  }

  // A new sign-in for the website as it is configured now.
  // dashboardBinding: the hash of the Dashboard sign-in this one depends on, or null.
  // ownerHandoff: true when issued through Owner handoff (Dashboard tab or App website view), false for visitor password login.
  create(agentId, { access, password, dashboardBinding = null, ownerHandoff = false } = {}) {
    if (!agentId) throw new Error("Website session agentId is required");
    const token = randomUUID();
    const issuedAtMs = this.now();
    this.sessions.set(websiteSessionHash(token), {
      agentId,
      access: String(access || ""),
      passwordBinding: passwordBinding(token, access, password),
      dashboardBinding: dashboardBinding || null,
      ownerHandoff: Boolean(ownerHandoff || dashboardBinding),
      issuedAtMs,
      expiresAtMs: issuedAtMs + this.ttlMs,
    });
    this.#persist();
    return token;
  }

  // Whether this token signs in to this website as it is configured now, plus whether it is an Owner session.
  // An expired sign-in, or one made under another password or access mode, is removed.
  // dashboardActive(hash) says whether a bound Dashboard sign-in still exists.
  verifySession(token, agentId, { access, password } = {}, { dashboardActive = () => false } = {}) {
    if (!token) return { valid: false, ownerSession: false };
    const hash = websiteSessionHash(token);
    const record = this.sessions.get(hash);
    if (!record || record.agentId !== agentId) return { valid: false, ownerSession: false };
    const stale =
      this.now() >= record.expiresAtMs ||
      record.access !== String(access || "") ||
      record.passwordBinding !== passwordBinding(token, access, password) ||
      (record.dashboardBinding !== null && !dashboardActive(record.dashboardBinding));
    if (stale) {
      this.sessions.delete(hash);
      this.#persist();
      return { valid: false, ownerSession: false };
    }
    const ownerSession = Boolean(
      record.dashboardBinding || record.ownerHandoff || record.access === "owner_only"
    );
    return { valid: true, ownerSession };
  }

  verify(token, agentId, site = {}, options = {}) {
    return this.verifySession(token, agentId, site, options).valid;
  }

  delete(token) {
    const deleted = this.sessions.delete(websiteSessionHash(token));
    if (deleted) this.#persist();
    return deleted;
  }

  #persist() {
    if (!this.sessions.size) {
      rmSync(this.path, { force: true });
      return;
    }
    writeAtomicJsonFile(this.path, {
      schema: "oysterun.website_session_hashes.v1",
      sessions: [...this.sessions].map(([hash, record]) => ({
        hash,
        agent_id: record.agentId,
        access: record.access,
        password_binding: record.passwordBinding,
        ...(record.dashboardBinding ? { dashboard_binding: record.dashboardBinding } : {}),
        ...(record.ownerHandoff ? { owner_handoff: true } : {}),
        issued_at_ms: record.issuedAtMs,
        expires_at_ms: record.expiresAtMs,
      })),
    });
  }
}
