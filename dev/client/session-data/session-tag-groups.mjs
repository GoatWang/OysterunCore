export const SESSION_TAG_EXPANSION_STORAGE_CONTRACT =
  "oysterun.session_tag_expansion.v1";

// P401 v3: case matters ("Review" and "review" are two groups); NFKC width forms are one.
export function normalizeSessionTagIdentity(value) {
  return String(value || "").normalize("NFKC");
}

export function canonicalClientSessionTags(row) {
  return Array.isArray(row?.tags)
    ? row.tags.filter((tag) => typeof tag === "string")
    : [];
}

export function groupRunningSessionsByPrimaryTag(rows = []) {
  const legacyLabels = new Map();
  for (const row of [...rows].sort((a, b) =>
    String(a.session_id || a.sessionId || a.id || "").localeCompare(String(b.session_id || b.sessionId || b.id || "")))) {
    const tags = canonicalClientSessionTags(row);
    if (tags.length && !legacyLabels.has(normalizeSessionTagIdentity(tags[0]))) {
      legacyLabels.set(normalizeSessionTagIdentity(tags[0]), tags[0]);
    }
  }
  const untagged = [];
  const groups = [];
  const byIdentity = new Map();
  for (const row of rows) {
    const tags = canonicalClientSessionTags(row);
    if (tags.length === 0) {
      untagged.push(row);
      continue;
    }
    const identity = normalizeSessionTagIdentity(tags[0]);
    let group = byIdentity.get(identity);
    if (!group) {
      group = { identity, label: row.primary_tag_label || legacyLabels.get(identity), rows: [] };
      byIdentity.set(identity, group);
      groups.push(group);
    }
    group.rows.push(row);
  }
  return { untagged, groups };
}

export function sessionTagExpansionStorageKey(hostStackScope) {
  return `${SESSION_TAG_EXPANSION_STORAGE_CONTRACT}:${encodeURIComponent(
    String(hostStackScope || "default")
  )}`;
}

export function readSessionTagExpansionState(storage, hostStackScope) {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(
      storage.getItem(sessionTagExpansionStorageKey(hostStackScope)) || "{}"
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed)
        .filter(([, expanded]) => [true, false].includes(expanded))
        .map(([identity, expanded]) => [
          normalizeSessionTagIdentity(identity),
          expanded,
        ])
        .filter(([identity]) => identity)
    );
  } catch {
    return {};
  }
}

export function writeSessionTagExpansionState(storage, hostStackScope, state) {
  if (!storage) return;
  storage.setItem(
    sessionTagExpansionStorageKey(hostStackScope),
    JSON.stringify(state || {})
  );
}

export function isSessionTagGroupExpanded(state, identity) {
  return state?.[normalizeSessionTagIdentity(identity)] !== false;
}

// P459: the Stopped category shares this memory but starts closed. A user tag
// cannot hold a control character, so it never collides with a tag called Stopped.
export const STOPPED_SESSIONS_GROUP_IDENTITY = "\u0000stopped";

export function isStoppedSessionsGroupExpanded(state) {
  return state?.[STOPPED_SESSIONS_GROUP_IDENTITY] === true;
}

const SESSION_TAG_EXPANSION_OWNER_REGISTRY = Symbol.for(
  "oysterun.session_tag_expansion_owner.v1"
);

function expansionOwnerRegistry() {
  const globalScope = globalThis;
  if (!globalScope[SESSION_TAG_EXPANSION_OWNER_REGISTRY]) {
    Object.defineProperty(globalScope, SESSION_TAG_EXPANSION_OWNER_REGISTRY, {
      configurable: false,
      enumerable: false,
      writable: false,
      value: new WeakMap(),
    });
  }
  return globalScope[SESSION_TAG_EXPANSION_OWNER_REGISTRY];
}

export function getSessionTagExpansionStateOwner(
  storage,
  hostStackScope,
  eventTarget = globalThis
) {
  if (!storage || (typeof storage !== "object" && typeof storage !== "function")) {
    throw new TypeError("Session category expansion storage is required");
  }
  const storageKey = sessionTagExpansionStorageKey(hostStackScope);
  const registry = expansionOwnerRegistry();
  let storageOwners = registry.get(storage);
  if (!storageOwners) {
    storageOwners = new Map();
    registry.set(storage, storageOwners);
  }
  const existing = storageOwners.get(storageKey);
  if (existing) return existing;

  let state = readSessionTagExpansionState(storage, hostStackScope);
  const listeners = new Set();
  const notify = () => {
    for (const listener of [...listeners]) listener(state);
  };
  const replaceState = (next, persist) => {
    if (JSON.stringify(next) === JSON.stringify(state)) return false;
    state = next;
    if (persist) writeSessionTagExpansionState(storage, hostStackScope, state);
    notify();
    return true;
  };
  const owner = Object.freeze({
    getState: () => state,
    subscribe(listener) {
      if (typeof listener !== "function") {
        throw new TypeError("Session category expansion listener must be a function");
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setExpanded(identity, expanded) {
      const normalized = normalizeSessionTagIdentity(identity);
      if (!normalized) return false;
      return replaceState({ ...state, [normalized]: expanded === true }, true);
    },
    toggleExpanded(identity) {
      const normalized = normalizeSessionTagIdentity(identity);
      if (!normalized) return false;
      return replaceState(
        { ...state, [normalized]: !isSessionTagGroupExpanded(state, normalized) },
        true
      );
    },
    setAllExpanded(identities, expanded) {
      const next = { ...state };
      for (const identity of identities || []) {
        const normalized = normalizeSessionTagIdentity(identity);
        if (normalized) next[normalized] = expanded === true;
      }
      return replaceState(next, true);
    },
  });

  if (typeof eventTarget?.addEventListener === "function") {
    eventTarget.addEventListener("storage", (event) => {
      if (event?.storageArea !== storage || event?.key !== storageKey) return;
      replaceState(readSessionTagExpansionState(storage, hostStackScope), false);
    });
  }
  storageOwners.set(storageKey, owner);
  return owner;
}
