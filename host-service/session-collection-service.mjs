import { randomUUID } from "node:crypto";
import { normalizePrimarySessionTagLabel } from "./session-tags.mjs";
import { MAX_SIDEBAR_SESSION_HISTORY } from "./session-history.mjs";

const SNAPSHOT_CONTRACT = "oysterun.session_collection_snapshot.v1";
const DELTA_CONTRACT = "oysterun.session_collection_delta.v1";

function requiredString(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

function timestamp(value) {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : 0;
}

export function compareSessionCollectionRows(left, right) {
  if (left.kind !== right.kind) return left.kind === "running" ? -1 : 1;
  const active = timestamp(right.last_active_at) - timestamp(left.last_active_at);
  if (active) return active;
  const started = timestamp(right.started_at) - timestamp(left.started_at);
  if (started) return started;
  return left.session_id.localeCompare(right.session_id);
}

function canonicalTelegramListenerAlert(alert) {
  if (alert === null || alert === undefined) return null;
  const canonical = {
    outage_id: requiredString(alert.outage_id, "telegram_listener_alert.outage_id"),
    reason_class: requiredString(alert.reason_class, "telegram_listener_alert.reason_class"),
    retryable: alert.retryable === true,
    outage_started_at: requiredString(alert.outage_started_at, "telegram_listener_alert.outage_started_at"),
  };
  if (typeof alert.bot_id_ending === "string" && /^\d+$/.test(alert.bot_id_ending.trim())) {
    canonical.bot_id_ending = alert.bot_id_ending.trim();
  }
  return canonical;
}

function canonicalRow(row) {
  const kind = row?.kind;
  if (kind !== "running" && kind !== "history") {
    throw new Error("Session collection row kind is invalid");
  }
  const sessionId = requiredString(row.session_id, "session_id");
  const agentId = requiredString(row.agent_id, "agent_id");
  const sessionName = requiredString(row.session_name, "session_name");
  const running = kind === "running";
  if (row.running !== running) {
    throw new Error("Session collection row lifecycle is invalid");
  }
  return {
    kind,
    session_id: sessionId,
    agent_id: agentId,
    session_name: sessionName,
    tags: Array.isArray(row.tags) ? [...row.tags] : [],
    primary_tag_label: normalizePrimarySessionTagLabel(row),
    session_tags_error: row.session_tags_error || null,
    session_tag_labels_error: row.session_tag_labels_error || null,
    agent_folder: row.agent_folder || null,
    agent_folder_real_path: running ? null : row.agent_folder_real_path || null,
    runtime: row.runtime || null,
    model: row.model || null,
    reasoning_effort: row.reasoning_effort || null,
    permission_mode: row.permission_mode || null,
    approval_policy: row.approval_policy || null,
    started_at: row.started_at || null,
    last_active_at: row.last_active_at || null,
    running,
    provider_lifecycle_active:
      running && row.provider_lifecycle_active === true,
    provider_activity: running ? canonicalProviderActivity(row.provider_activity) : null,
    // P516: the live model switch travels on the pushed per-Session row.
    model_switch: running && row.model_switch ? JSON.parse(JSON.stringify(row.model_switch)) : null,
    // P317: the once-per-outage Chat reminder input (no token, chat or users).
    telegram_listener_alert: running ? canonicalTelegramListenerAlert(row.telegram_listener_alert) : null,
    // P343: the live Session that uses this folder's Telegram while it blocks this one.
    telegram_folder_owner_session_id: running ? row.telegram_folder_owner_session_id || null : null,
    resume_supported: running ? false : row.resume_supported === true,
    resume_unavailable_reason: running
      ? null
      : row.resume_unavailable_reason || null,
    restore_failed: !running && row.restore_failed === true,
    restore_failed_reason:
      !running && row.restore_failed === true
        ? requiredString(row.restore_failed_reason, "restore_failed_reason")
        : null,
    restore_failed_oom_confirmed:
      !running && row.restore_failed === true && row.restore_failed_oom_confirmed === true,
    manual_start_supported:
      !running && row.restore_failed === true && row.manual_start_supported === true,
    manual_start_setup_reason:
      !running && row.restore_failed === true
        ? row.manual_start_setup_reason || null
        : null,
  };
}

export function isSessionCollectionLiveSessionAdmitted(session, binding) {
  if (!session || !binding) return false;
  const sessionId = session.id || session.sessionId;
  const agentId = session.agentId || session.agent_id;
  const providerReady =
    session.providerReadinessDeferred === true
      ? session._ready === true ||
        (session.providerAuthRequired && session.chatShellReady === true)
      : session.chatShellReady === true && session.alive !== false;
  return Boolean(
      sessionId &&
      agentId &&
      providerReady &&
      session.historyCommitted === true &&
      binding.host_session_id === sessionId &&
      binding.host_agent_id === agentId &&
      typeof binding.matrix_room_id === "string" &&
      binding.matrix_room_id.trim()
  );
}

export function admitSessionCollectionLiveSession({
  session,
  binding,
  admittedSessionIds,
  required = false,
} = {}) {
  if (!(admittedSessionIds instanceof Set)) {
    throw new Error("Session collection admission set is required");
  }
  if (!isSessionCollectionLiveSessionAdmitted(session, binding)) {
    if (!required) return null;
    const error = new Error(
      `Session collection admission prerequisites are incomplete: readiness_deferred=${
        session?.providerReadinessDeferred === true
      } provider_ready=${
        session?.providerReadinessDeferred === true
          ? session?._ready === true ||
            Boolean(
              session?.providerAuthRequired &&
                session?.chatShellReady === true
            )
          : session?.chatShellReady === true && session?.alive !== false
      } history=${session?.historyCommitted === true} binding=${Boolean(binding)}`
    );
    error.code = "session_collection_admission_incomplete";
    throw error;
  }
  const sessionId = session.id || session.sessionId;
  admittedSessionIds.add(sessionId);
  return sessionId;
}

function rowsByIdentity(rows) {
  const selected = new Map();
  for (const source of rows) {
    const row = canonicalRow(source);
    const prior = selected.get(row.session_id);
    if (!prior || (row.kind === "running" && prior.kind === "history")) {
      selected.set(row.session_id, row);
    }
  }
  return selected;
}

function comparable(row) {
  const { collection_revision, row_revision, ...rest } = row;
  return JSON.stringify(rest);
}

function canonicalProviderActivity(value) {
  return value === "typing" || value === "working" ? value : null;
}

// P466: what the Session list shows, by the rule of the Chat panel: Claude
// replying is Typing, only background work left is Working. Claude's own turns
// and work outlast the outbox, so a message in progress alone cannot tell.
export function sessionProviderActivity({ providerLifecycleActive, claudeBackgroundWork }) {
  if (claudeBackgroundWork?.replying === true) return "typing";
  if (claudeBackgroundWork?.still_working === true) return "working";
  return providerLifecycleActive === true ? "typing" : null;
}

// P459 / P817: the Stopped header draws from this count; its sidebar list is
// capped at MAX_SIDEBAR_SESSION_HISTORY (100) newest stopped Sessions.
function stoppedCount(map) {
  const total = [...map.values()].filter((row) => row.kind === "history").length;
  return Math.min(MAX_SIDEBAR_SESSION_HISTORY, total);
}

function selectRows(map, view) {
  const rows = [...map.values()].filter(
    (row) => view === "all" || row.kind === "running"
  );
  rows.sort(compareSessionCollectionRows);
  return rows.map((row) => ({ ...row }));
}

export class SessionCollectionService {
  constructor({ readRows, collectionId = randomUUID(), retention = 128 } = {}) {
    if (typeof readRows !== "function") {
      throw new Error("Session collection requires a canonical row reader");
    }
    this.readRows = readRows;
    this.collectionId = requiredString(collectionId, "collection_id");
    this.retention = Math.max(1, Number(retention) || 128);
    this.revision = 0;
    this.rows = new Map();
    this.deltas = [];
    this.listeners = new Set();
  }

  subscribe(listener) {
    if (typeof listener !== "function") throw new Error("listener is required");
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  reconcile({ changeKinds = ["reconcile"], affectedSessionIds = [] } = {}) {
    const incoming = rowsByIdentity(this.readRows());
    const changedIds = new Set(affectedSessionIds.filter(Boolean));
    const upserts = [];
    const removals = [];

    for (const [sessionId, source] of incoming) {
      const prior = this.rows.get(sessionId);
      if (!prior || comparable(prior) !== comparable(source)) {
        changedIds.add(sessionId);
        upserts.push(source);
      }
    }
    for (const sessionId of this.rows.keys()) {
      if (!incoming.has(sessionId)) {
        changedIds.add(sessionId);
        removals.push({ session_id: sessionId, disposition: "absent" });
      }
    }
    if (!upserts.length && !removals.length) return null;

    const fromRevision = this.revision;
    this.revision += 1;
    const next = new Map();
    for (const [sessionId, source] of incoming) {
      const prior = this.rows.get(sessionId);
      const changed = !prior || comparable(prior) !== comparable(source);
      next.set(sessionId, {
        ...source,
        collection_revision: this.revision,
        row_revision: changed ? this.revision : prior.row_revision,
      });
    }
    this.rows = next;
    const changedSet = new Set(upserts.map((row) => row.session_id));
    const delta = {
      contract: DELTA_CONTRACT,
      collection_id: this.collectionId,
      from_revision: fromRevision,
      revision: this.revision,
      upserts: [...this.rows.values()]
        .filter((row) => changedSet.has(row.session_id))
        .map((row) => ({ ...row })),
      removals,
      reset_required: false,
    };
    this.deltas.push(delta);
    if (this.deltas.length > this.retention) this.deltas.shift();
    const event = {
      type: "sessions.collection.changed",
      collection_id: this.collectionId,
      revision: this.revision,
      change_kinds: [...new Set(changeKinds.filter(Boolean))],
      affected_session_ids: [...changedIds].sort(),
    };
    for (const listener of [...this.listeners]) listener(event);
    return event;
  }

  snapshot({ view = "all" } = {}) {
    if (view !== "all" && view !== "running") throw new Error("invalid view");
    return {
      contract: SNAPSHOT_CONTRACT,
      collection_id: this.collectionId,
      revision: this.revision,
      stopped_count: stoppedCount(this.rows),
      rows: selectRows(this.rows, view),
    };
  }

  delta({ sinceRevision, view = "all", collectionId = this.collectionId } = {}) {
    if (view !== "all" && view !== "running") throw new Error("invalid view");
    if (!Number.isSafeInteger(sinceRevision) || sinceRevision < 0) {
      throw new Error("since_revision must be a non-negative integer");
    }
    if (collectionId !== this.collectionId || sinceRevision > this.revision) {
      return {
        contract: DELTA_CONTRACT,
        collection_id: this.collectionId,
        from_revision: sinceRevision,
        revision: this.revision,
        upserts: [],
        removals: [],
        reset_required: true,
      };
    }
    if (sinceRevision === this.revision) {
      return {
        contract: DELTA_CONTRACT,
        collection_id: this.collectionId,
        from_revision: sinceRevision,
        revision: this.revision,
        stopped_count: stoppedCount(this.rows),
        upserts: [],
        removals: [],
        reset_required: false,
      };
    }
    const first = this.deltas[0];
    if (!first || sinceRevision < first.from_revision) {
      return {
        contract: DELTA_CONTRACT,
        collection_id: this.collectionId,
        from_revision: sinceRevision,
        revision: this.revision,
        upserts: [],
        removals: [],
        reset_required: true,
      };
    }
    const latestById = new Map();
    const removed = new Map();
    for (const delta of this.deltas) {
      if (delta.revision <= sinceRevision) continue;
      for (const row of delta.upserts) {
        latestById.set(row.session_id, row);
        removed.delete(row.session_id);
      }
      for (const removal of delta.removals) {
        latestById.delete(removal.session_id);
        removed.set(removal.session_id, removal);
      }
    }
    const visible = (row) => view === "all" || row.kind === "running";
    return {
      contract: DELTA_CONTRACT,
      collection_id: this.collectionId,
      from_revision: sinceRevision,
      revision: this.revision,
      stopped_count: stoppedCount(this.rows),
      upserts: [...latestById.values()].filter(visible).map((row) => ({ ...row })),
      removals: [
        ...removed.values(),
        ...[...latestById.values()]
          .filter((row) => !visible(row))
          .map((row) => ({ session_id: row.session_id, disposition: row.kind })),
      ],
      reset_required: false,
    };
  }

  diagnostics() {
    return {
      collection_id: this.collectionId,
      revision: this.revision,
      row_count: this.rows.size,
      retained_delta_count: this.deltas.length,
      listener_count: this.listeners.size,
    };
  }
}

export const SESSION_COLLECTION_CONTRACTS = Object.freeze({
  snapshot: SNAPSHOT_CONTRACT,
  delta: DELTA_CONTRACT,
});
