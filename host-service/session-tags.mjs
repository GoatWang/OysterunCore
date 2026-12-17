import { writeAtomicJsonFile, writeAtomicTextFile } from "./atomic-file.mjs";
import { randomUUID } from "node:crypto";
import { hostStoragePath } from "./storage-layout.mjs";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const SESSION_TAGS_CONTRACT = "oysterun.session_tags.v1";
export const MAX_SESSION_TAGS = 10;
export const MAX_SESSION_TAG_VISIBLE_CHARACTERS = 128;

const CONTROL_OR_LINE_SEPARATOR = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

export class SessionTagsValidationError extends Error {
  constructor(message, code = "invalid_session_tags") {
    super(message);
    this.name = "SessionTagsValidationError";
    this.code = code;
  }
}

// P401 v3 (Owner 2026-10-26): text that differs only in case is a different tag; full-width and
// half-width forms (NFKC) are still the same tag. Stored tags are not rewritten.
export function sessionTagIdentity(value) {
  return String(value).normalize("NFKC");
}

// The identity before P401 v3. The category label store keeps a copy of its labels under this
// identity (see SessionTagLabelsStore) so that an earlier Host version can still use the store.
function legacySessionTagIdentity(value) {
  return String(value).normalize("NFKC").toLocaleLowerCase("und");
}

export function countVisibleSessionTagCharacters(value) {
  return [...GRAPHEME_SEGMENTER.segment(String(value))].length;
}

export function normalizeSessionTag(value, { index = null } = {}) {
  const label = `Session tag${index === null ? "" : ` ${index + 1}`}`;
  if (typeof value !== "string") {
    throw new SessionTagsValidationError(`${label} must be a string`);
  }
  const tag = value.trim();
  if (!tag) {
    throw new SessionTagsValidationError(
      `${label} must not be empty`,
      "empty_session_tag"
    );
  }
  if (tag.includes(",")) {
    throw new SessionTagsValidationError(
      `${label} must not contain a comma`,
      "session_tag_comma_forbidden"
    );
  }
  if (CONTROL_OR_LINE_SEPARATOR.test(value)) {
    throw new SessionTagsValidationError(
      `${label} must not contain line breaks or control characters`,
      "session_tag_control_character_forbidden"
    );
  }
  if (
    countVisibleSessionTagCharacters(tag) > MAX_SESSION_TAG_VISIBLE_CHARACTERS
  ) {
    throw new SessionTagsValidationError(
      `${label} must be at most ${MAX_SESSION_TAG_VISIBLE_CHARACTERS} visible Unicode characters`,
      "session_tag_too_long"
    );
  }
  return tag;
}

export function normalizeSessionTags(value, { legacyMissing = false } = {}) {
  if (value === undefined && legacyMissing) return [];
  if (!Array.isArray(value)) {
    throw new SessionTagsValidationError(
      "Session tags must be an ordered array"
    );
  }
  if (value.length > MAX_SESSION_TAGS) {
    throw new SessionTagsValidationError(
      `A Session may contain at most ${MAX_SESSION_TAGS} tags`,
      "too_many_session_tags"
    );
  }
  const identities = new Set();
  return value.map((entry, index) => {
    const tag = normalizeSessionTag(entry, { index });
    const identity = sessionTagIdentity(tag);
    if (identities.has(identity)) {
      throw new SessionTagsValidationError(
        `Session tag ${index + 1} duplicates an earlier tag`,
        "duplicate_session_tag"
      );
    }
    identities.add(identity);
    return tag;
  });
}

export function canonicalSessionTags(record) {
  return normalizeSessionTags(record?.tags, { legacyMissing: true });
}

// Owning projection keeps the Session and exposes corruption without treating
// invalid metadata as valid tags or changing the persisted record.
export function projectSessionTags(record) {
  if (record?.session_tags_error)
    return { tags: [], session_tags_error: record.session_tags_error };
  try {
    return { tags: canonicalSessionTags(record), session_tags_error: null };
  } catch (error) {
    return {
      tags: [],
      session_tags_error: {
        code: error.code || "invalid_session_tags",
        message: error.message || String(error),
      },
    };
  }
}

export function parseSessionTagsCliValue(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new SessionTagsValidationError(
      "--tags requires a comma-separated ordered tag list"
    );
  }
  return normalizeSessionTags(value.split(","));
}

export function groupRunningSessionsByPrimaryTag(rows = []) {
  const legacyLabels = new Map();
  for (const row of [...rows].sort((a, b) =>
    String(a.session_id || a.sessionId || a.id || "").localeCompare(
      String(b.session_id || b.sessionId || b.id || "")
    )
  )) {
    const tags = canonicalSessionTags(row);
    if (tags.length && !legacyLabels.has(sessionTagIdentity(tags[0]))) {
      legacyLabels.set(sessionTagIdentity(tags[0]), tags[0]);
    }
  }
  const untagged = [];
  const groups = [];
  const groupByIdentity = new Map();
  for (const row of rows) {
    const tags = canonicalSessionTags(row);
    if (tags.length === 0) {
      untagged.push({ ...row, tags });
      continue;
    }
    const identity = sessionTagIdentity(tags[0]);
    let group = groupByIdentity.get(identity);
    if (!group) {
      group = {
        identity,
        label: row.primary_tag_label || legacyLabels.get(identity),
        sessions: [],
      };
      groupByIdentity.set(identity, group);
      groups.push(group);
    }
    group.sessions.push({ ...row, tags });
  }
  return { untagged, groups };
}

export class RecentSessionTagsStore {
  constructor(configDir) {
    this.path = hostStoragePath(configDir, "session-tags.json");
  }

  read() {
    if (!existsSync(this.path)) return [];
    const parsed = JSON.parse(readFileSync(this.path, "utf8"));
    if (
      !parsed ||
      parsed.contract !== SESSION_TAGS_CONTRACT ||
      !Array.isArray(parsed.recent_tags)
    ) {
      throw new Error(`Invalid recent Session tags store: ${this.path}`);
    }
    return normalizeSessionTags(parsed.recent_tags).slice(0, MAX_SESSION_TAGS);
  }

  recordSuccessfulUse(tags) {
    const supplied = normalizeSessionTags(tags);
    if (supplied.length === 0) return [];
    const suppliedIdentities = new Set(supplied.map(sessionTagIdentity));
    const next = [
      ...supplied,
      ...this.read().filter(
        (tag) => !suppliedIdentities.has(sessionTagIdentity(tag))
      ),
    ].slice(0, MAX_SESSION_TAGS);
    writeAtomicJsonFile(this.path, { contract: SESSION_TAGS_CONTRACT, recent_tags: next });
    return next;
  }
}

export function resolveSessionStartTags(body, auth) {
  if (Object.prototype.hasOwnProperty.call(body, "tags")) {
    return normalizeSessionTags(body.tags);
  }
  return auth?.grant?.grant_kind === "live_session" && auth.actorSession
    ? normalizeSessionTags([auth.actorSession.sessionName])
    : [];
}

export function normalizePrimarySessionTagLabel(row) {
  if (row.primary_tag_label == null) return null;
  const label = normalizeSessionTag(row.primary_tag_label);
  const tags = canonicalSessionTags(row);
  if (
    !tags.length ||
    sessionTagIdentity(label) !== sessionTagIdentity(tags[0])
  ) {
    throw new SessionTagsValidationError(
      "Category label must match the primary tag"
    );
  }
  return label;
}

const LABEL_CONTRACT = "oysterun.session_tag_labels.v1";

const defineLabel = (labels, key, value) =>
  // defineProperty handles user-controlled identities such as __proto__.
  Object.defineProperty(labels, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });

// One current value per owned identity; neither a recent-ten chooser nor an
// action log. Sequence is Host-local successful-save order, never activity time.
// P401 v3 file form: `labels` stays in the earlier form (keyed by the identity
// before v3, lower case), so an earlier Host version, for example after a
// rollback, still reads and saves the store; `case_labels` holds the labels by
// the current identity and is ignored by earlier versions. read() returns
// `labels` by the current identity and `legacyLabels` in the earlier form. A
// store without `case_labels` (written by an earlier version) is read from
// `labels`.
export class SessionTagLabelsStore {
  constructor(configDir, { replace = renameSync } = {}) {
    this.path = hostStoragePath(configDir, "session-tag-labels.json");
    this.replace = replace;
  }

  read() {
    if (!existsSync(this.path))
      return {
        contract: LABEL_CONTRACT,
        sequence: 0,
        labels: {},
        legacyLabels: {},
      };
    const state = JSON.parse(readFileSync(this.path, "utf8"));
    const isMap = (value) =>
      Boolean(value) && typeof value === "object" && !Array.isArray(value);
    if (
      state?.contract !== LABEL_CONTRACT ||
      !Number.isSafeInteger(state.sequence) ||
      state.sequence < 0 ||
      !isMap(state.labels) ||
      (state.case_labels !== undefined && !isMap(state.case_labels))
    ) {
      throw new Error("Invalid Session category label store");
    }
    const entryOf = (entry) => {
      const label = normalizeSessionTag(entry?.label);
      if (
        !Number.isSafeInteger(entry.sequence) ||
        entry.sequence < 1 ||
        entry.sequence > state.sequence
      ) {
        throw new Error("Invalid Session category label provenance");
      }
      return { label, sequence: entry.sequence };
    };
    const legacyLabels = {};
    const fromLegacy = {};
    for (const [key, raw] of Object.entries(state.labels)) {
      const entry = entryOf(raw);
      const identity = sessionTagIdentity(entry.label);
      const legacy = legacySessionTagIdentity(entry.label);
      // A candidate build of P401 v3 keyed `labels` by the current identity.
      if (
        (key !== legacy && key !== identity) ||
        Object.prototype.hasOwnProperty.call(fromLegacy, identity)
      ) {
        throw new Error("Invalid Session category label provenance");
      }
      defineLabel(fromLegacy, identity, entry);
      if (
        !Object.prototype.hasOwnProperty.call(legacyLabels, legacy) ||
        legacyLabels[legacy].sequence < entry.sequence
      ) {
        defineLabel(legacyLabels, legacy, entry);
      }
    }
    let labels = fromLegacy;
    if (state.case_labels !== undefined) {
      labels = {};
      for (const [key, raw] of Object.entries(state.case_labels)) {
        const entry = entryOf(raw);
        if (
          sessionTagIdentity(entry.label) !== key ||
          Object.prototype.hasOwnProperty.call(labels, key)
        ) {
          throw new Error("Invalid Session category label provenance");
        }
        defineLabel(labels, key, entry);
      }
    }
    return {
      contract: state.contract,
      sequence: state.sequence,
      labels,
      legacyLabels,
    };
  }

  ownedLabels(owners) {
    const labels = new Map();
    labels.ownerErrors = new Map();
    // Legacy chronology is unknown. Lowest stable Session ID then stored tag
    // order provides a read-only fallback independent of activity ordering.
    for (const owner of [...owners].sort((a, b) =>
      String(a.session_id || a.sessionId || a.id).localeCompare(
        String(b.session_id || b.sessionId || b.id)
      )
    )) {
      const projection = projectSessionTags(owner);
      if (projection.session_tags_error) {
        labels.ownerErrors.set(
          owner.session_id || owner.sessionId || owner.id,
          projection.session_tags_error
        );
        continue;
      }
      for (const tag of projection.tags) {
        const identity = sessionTagIdentity(tag);
        if (!labels.has(identity)) labels.set(identity, tag);
      }
    }
    return labels;
  }

  labelsFor(owners) {
    const labels = this.ownedLabels(owners);
    let state;
    try {
      state = this.read();
    } catch (error) {
      labels.storeError = {
        code: "session_tag_labels_unavailable",
        message: error.message || String(error),
      };
      return labels; // Read-only deterministic fallback; corrupted provenance is untouched.
    }
    const ownedState = Object.fromEntries(
      Object.entries(state.labels).filter(([identity]) => labels.has(identity))
    );
    const legacyOwned = new Set([...labels.keys()].map(legacySessionTagIdentity));
    const ownedLegacy = Object.fromEntries(
      Object.entries(state.legacyLabels).filter(([key]) => legacyOwned.has(key))
    );
    if (
      Object.keys(ownedState).length !== Object.keys(state.labels).length ||
      Object.keys(ownedLegacy).length !== Object.keys(state.legacyLabels).length
    ) {
      try {
        this.writeState({
          ...state,
          labels: ownedState,
          legacyLabels: ownedLegacy,
        });
      } catch (error) {
        labels.storeError = {
          code: "session_tag_labels_unavailable",
          message: error.message || String(error),
        };
      }
    }
    for (const identity of labels.keys()) {
      if (Object.prototype.hasOwnProperty.call(state.labels, identity)) {
        labels.set(identity, state.labels[identity].label);
      }
    }
    return labels;
  }

  captureRollback({ write = writeFileSync, replace = renameSync } = {}) {
    const mode = existsSync(this.path) ? statSync(this.path).mode & 0o600 : 0o600;
    const before = existsSync(this.path) ? readFileSync(this.path) : null;
    return () => {
      if (before === null) {
        if (existsSync(this.path)) rmSync(this.path);
        return;
      }
      writeAtomicTextFile(this.path, before, "utf8", {
        replace, mode, ...(write === writeFileSync ? {} : {write}),
      });
    };
  }

  recordSuccessfulSave(tags, owners) {
    const supplied = normalizeSessionTags(tags);
    const owned = this.ownedLabels(owners);
    const state = this.read();
    if (state.sequence === Number.MAX_SAFE_INTEGER)
      throw new Error("Session tag save sequence exhausted");
    const sequence = state.sequence + 1;
    const labels = Object.fromEntries(
      Object.entries(state.labels).filter(([identity]) => owned.has(identity))
    );
    const legacyOwned = new Set([...owned.keys()].map(legacySessionTagIdentity));
    const legacyLabels = Object.fromEntries(
      Object.entries(state.legacyLabels).filter(([key]) => legacyOwned.has(key))
    );
    for (const label of supplied) {
      const identity = sessionTagIdentity(label);
      if (!owned.has(identity))
        throw new Error("Saved tag has no Session owner");
      defineLabel(labels, identity, { label, sequence });
      // The earlier form keeps one label per lower-case identity: the latest save.
      defineLabel(legacyLabels, legacySessionTagIdentity(label), { label, sequence });
    }
    const next = { contract: LABEL_CONTRACT, sequence, labels, legacyLabels };
    this.writeState(next);
    return next;
  }

  // A state from read() or recordSuccessfulSave() is written in the file form
  // above; any other object is written as given.
  writeState(state) {
    const file = state.legacyLabels
      ? {
          contract: state.contract,
          sequence: state.sequence,
          labels: state.legacyLabels,
          case_labels: state.labels,
        }
      : state;
    writeAtomicJsonFile(this.path, file, { replace: (from, to) => this.replace(from, to) });
  }
}

// Narrow synchronous save boundary. Required labels commit last, after durable
// tags and admission. A failed write/admission restores the bounded history
// snapshot and runtime tags; no generic journal or historical migration.
export function commitSessionTagSave({
  tags,
  writeTags,
  rollbackTags,
  admit = () => {},
  rollbackAdmission = () => {},
  store,
  owners,
  promote = true,
  publish = () => {},
  rollbackPublication = () => {},
}) {
  const next = normalizeSessionTags(tags);
  // Detect malformed provenance before changing any Session state.
  if (promote) store.read();
  const rollbackLabels = promote ? store.captureRollback() : () => {};
  let labelsCommitted = false;
  let publicationStarted = false;
  try {
    writeTags(next);
    admit();
    if (promote) {
      store.recordSuccessfulSave(next, owners());
      labelsCommitted = true;
    }
    publicationStarted = true;
    publish();
  } catch (error) {
    const failures = [error];
    for (const rollback of [
      labelsCommitted ? rollbackLabels : () => {},
      rollbackAdmission,
      rollbackTags,
    ]) {
      try {
        rollback();
      } catch (failure) {
        failures.push(failure);
      }
    }
    if (publicationStarted) {
      try {
        rollbackPublication();
      } catch (failure) {
        failures.push(failure);
      }
    }
    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "Session tag save and rollback failed"
      );
    throw error;
  }
  return next;
}
