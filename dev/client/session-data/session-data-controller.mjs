const METADATA_CONTRACT = "routec.p236_live_session_metadata.v1";
const LEGACY_PROJECTION_CONTRACT =
  "routec.p217_live_session_switcher_projection.v1";
const LIVE_UNREAD_CONTRACT =
  "routec.p236_live_completed_session_unread_projection.v1";
const COLLECTION_SNAPSHOT_CONTRACT = "oysterun.session_collection_snapshot.v1";
const COLLECTION_DELTA_CONTRACT = "oysterun.session_collection_delta.v1";

function requiredString(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Session data ${label} is required.`);
  }
  return value;
}

function nullableString(value, label) {
  if (value !== null && typeof value !== "string") {
    throw new Error(`Session data ${label} must be a string or null.`);
  }
  return value;
}

function assertCoreRow(row, { allowBinding }) {
  const validKind = row?.kind === "running" || row?.kind === "history";
  if (!validKind || row.running !== (row.kind === "running")) {
    throw new Error("Session data contains an invalid live row.");
  }
  requiredString(row.session_id, "Session identity");
  requiredString(row.agent_id, "agent identity");
  requiredString(row.session_name, "Session name");
  for (const field of [
    "agent_folder",
    "runtime",
    "model",
    "started_at",
    "last_active_at",
    "resume_unavailable_reason",
  ]) {
    nullableString(row[field], field);
  }
  for (const field of [
    "restore_failed_reason",
    "manual_start_setup_reason",
    "agent_folder_real_path",
  ]) {
    if (field in row) nullableString(row[field], field);
  }
  if (allowBinding) nullableString(row.matrix_room_id, "Matrix room identity");
  if (typeof row.resume_supported !== "boolean") {
    throw new Error("Session data rows require explicit resume support.");
  }
  if ("tags" in row && !Array.isArray(row.tags)) {
    throw new Error("Session data row tags must be an array.");
  }
  if (row.primary_tag_label != null && (
    typeof row.primary_tag_label !== "string" || !row.tags?.length ||
    row.primary_tag_label.normalize("NFKC") !== row.tags[0].normalize("NFKC")
  )) throw new Error("Session data category label must match the primary tag.");
  if (row.kind === "running" && row.resume_supported !== false) {
    throw new Error("Session data live rows cannot claim History resume.");
  }
  if (
    "provider_lifecycle_active" in row &&
    typeof row.provider_lifecycle_active !== "boolean"
  ) {
    throw new Error("Session data provider lifecycle activity must be boolean.");
  }
  if (row.kind === "history" && row.provider_lifecycle_active === true) {
    throw new Error("Session History cannot claim active provider lifecycle.");
  }
  if (
    row.telegram_listener_alert != null &&
    (typeof row.telegram_listener_alert !== "object" ||
      typeof row.telegram_listener_alert.outage_id !== "string" ||
      row.kind !== "running")
  ) {
    throw new Error("Session data Telegram listener reminder must belong to a live Session.");
  }
  if ("restore_failed" in row && typeof row.restore_failed !== "boolean") {
    throw new Error("Session data rows require explicit restore failure state.");
  }
  if (
    "manual_start_supported" in row &&
    typeof row.manual_start_supported !== "boolean"
  ) {
    throw new Error("Session data rows require explicit manual Start support.");
  }
  if (
    row.kind === "running" &&
    (row.restore_failed === true || row.manual_start_supported === true)
  ) {
    throw new Error("Running Sessions cannot claim restore failure recovery.");
  }
  if (row.restore_failed && !row.restore_failed_reason) {
    throw new Error("Restore-failed History requires an exact reason.");
  }
  return row;
}

function assertVersionedCoreRow(row) {
  assertCoreRow(row, { allowBinding: false });
  if (
    !Number.isSafeInteger(row.collection_revision) ||
    row.collection_revision < 0 ||
    !Number.isSafeInteger(row.row_revision) ||
    row.row_revision < 1 ||
    row.row_revision > row.collection_revision
  ) {
    throw new Error("Session collection row revision is invalid.");
  }
  return row;
}

export function assertSessionCollectionSnapshot(value) {
  if (
    value?.contract !== COLLECTION_SNAPSHOT_CONTRACT ||
    typeof value.collection_id !== "string" ||
    !value.collection_id.trim() ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !Array.isArray(value.rows)
  ) {
    throw new Error("Session collection snapshot is unavailable.");
  }
  const identities = new Set();
  for (const row of value.rows) {
    assertVersionedCoreRow(row);
    if (row.collection_revision !== value.revision || identities.has(row.session_id)) {
      throw new Error("Session collection snapshot contains invalid identities.");
    }
    identities.add(row.session_id);
  }
  return value;
}

export function assertSessionCollectionDelta(value) {
  if (
    value?.contract !== COLLECTION_DELTA_CONTRACT ||
    typeof value.collection_id !== "string" ||
    !value.collection_id.trim() ||
    !Number.isSafeInteger(value.from_revision) ||
    !Number.isSafeInteger(value.revision) ||
    value.from_revision < 0 ||
    (value.reset_required !== true && value.revision < value.from_revision) ||
    !Array.isArray(value.upserts) ||
    !Array.isArray(value.removals) ||
    typeof value.reset_required !== "boolean"
  ) {
    throw new Error("Session collection delta is unavailable.");
  }
  if (value.reset_required && (value.upserts.length || value.removals.length)) {
    throw new Error("Session collection reset delta must not contain rows.");
  }
  const identities = new Set();
  for (const row of value.upserts) {
    assertVersionedCoreRow(row);
    // A catch-up envelope may coalesce several retained revisions. Each
    // complete row identifies the revision where that row last changed; the
    // envelope revision identifies the final collection state represented.
    if (
      row.collection_revision <= value.from_revision ||
      row.collection_revision > value.revision ||
      identities.has(row.session_id)
    ) {
      throw new Error("Session collection delta contains invalid upserts.");
    }
    identities.add(row.session_id);
  }
  for (const removal of value.removals) {
    requiredString(removal?.session_id, "removed Session identity");
    if (identities.has(removal.session_id)) {
      throw new Error("Session collection delta both upserts and removes one identity.");
    }
    identities.add(removal.session_id);
  }
  return value;
}

function assertUniqueRows(rows, options) {
  const identities = new Set();
  for (const row of rows) {
    assertCoreRow(row, options);
    if (identities.has(row.session_id)) {
      throw new Error("Session data contains duplicate Session identities.");
    }
    identities.add(row.session_id);
  }
  return rows;
}

export function assertSessionMetadataResponse(value) {
  const rows = Array.isArray(value?.session_rows) ? value.session_rows : null;
  if (
    value?.status !== "session_list_metadata" ||
    value.session_switcher_metadata_contract !== METADATA_CONTRACT ||
    !rows ||
    !Number.isSafeInteger(value.session_count) ||
    value.session_count !== rows.length
  ) {
    throw new Error("Session metadata response is unavailable.");
  }
  assertUniqueRows(rows, { allowBinding: false });
  for (const row of rows) {
    if ("matrix_room_id" in row || "has_unread_completed_message" in row) {
      throw new Error("Session metadata response contains decoration fields.");
    }
  }
  return value;
}

function assertPreview(entry, { liveOnly }) {
  requiredString(entry?.session_id, "preview Session identity");
  requiredString(entry?.status, "preview status");
  const applicability = entry.completed_unread_status;
  if (liveOnly && applicability === "not_applicable") {
    for (const field of [
      "latest_completed_event_id",
      "latest_completed_stream_seq",
      "read_through_stream_seq",
      "has_unread_completed_message",
    ]) {
      if (field in entry) {
        throw new Error("History-only unread fields must be omitted.");
      }
    }
    return entry;
  }
  if (liveOnly && applicability !== "ready") {
    throw new Error("Live unread applicability is unknown.");
  }
  if (typeof entry.has_unread_completed_message !== "boolean") {
    throw new Error("Session unread truth is missing.");
  }
  if (!Number.isSafeInteger(entry.latest_completed_stream_seq)) {
    throw new Error("Session completed sequence is missing.");
  }
  if (!Number.isSafeInteger(entry.read_through_stream_seq)) {
    throw new Error("Session read cursor is missing.");
  }
  nullableString(entry.latest_completed_event_id, "completed event identity");
  return entry;
}

export function assertSessionDecorationResponse(value) {
  const rows = Array.isArray(value?.session_rows) ? value.session_rows : null;
  const previews = Array.isArray(value?.previews) ? value.previews : null;
  const liveOnly = value?.unread_scope === "live";
  const legacy =
    value?.session_switcher_projection_contract === LEGACY_PROJECTION_CONTRACT;
  if (
    value?.status !== "session_list_previews" ||
    !rows ||
    !previews ||
    !Number.isSafeInteger(value.session_count) ||
    value.session_count !== rows.length ||
    !Number.isSafeInteger(value.unread_session_count) ||
    value.unread_session_count < 0 ||
    value.session_switcher_projection_batched !== true ||
    value.session_switcher_per_row_http_requests !== 0 ||
    value.session_switcher_matrix_query_count !== 0 ||
    (!legacy && !liveOnly) ||
    (liveOnly && value.unread_projection_contract !== LIVE_UNREAD_CONTRACT)
  ) {
    throw new Error("Session decoration response is unavailable.");
  }
  assertUniqueRows(rows, { allowBinding: true });
  const previewIds = new Set();
  for (const preview of previews) {
    assertPreview(preview, { liveOnly });
    if (previewIds.has(preview.session_id)) {
      throw new Error("Session decoration contains duplicate previews.");
    }
    previewIds.add(preview.session_id);
  }
  if (rows.some((row) => !previewIds.has(row.session_id))) {
    throw new Error("Session decoration roster and previews do not match.");
  }
  if (
    liveOnly &&
    value.unread_session_count !==
      previews.filter(
        (entry) =>
          entry.completed_unread_status === "ready" &&
          entry.has_unread_completed_message === true
      ).length
  ) {
    throw new Error("Session decoration unread aggregate does not match rows.");
  }
  return value;
}

export function assertSessionUnreadProjectionResponse(value) {
  const unreadSessions = Array.isArray(value?.unread_sessions)
    ? value.unread_sessions : null;
  if (value?.unread_scope !== "live" ||
      value?.unread_projection_contract !== LIVE_UNREAD_CONTRACT ||
      !unreadSessions || !Number.isSafeInteger(value.unread_session_count) ||
      value.unread_session_count < 0) {
    throw new Error("Session unread projection response is unavailable.");
  }
  if (
    (value.collection_id !== undefined ||
      value.collection_revision !== undefined) &&
    (typeof value.collection_id !== "string" ||
      !value.collection_id.trim() ||
      !Number.isSafeInteger(value.collection_revision) ||
      value.collection_revision < 0)
  ) {
    throw new Error("Session unread projection collection generation is invalid.");
  }
  const identities = new Set();
  let unreadCount = 0;
  for (const entry of unreadSessions) {
    requiredString(entry?.session_id, "unread Session identity");
    requiredString(entry?.matrix_room_id, "unread Matrix room identity");
    nullableString(entry.latest_completed_event_id, "completed event identity");
    nullableString(entry.read_through_event_id, "read cursor event identity");
    if (!Number.isSafeInteger(entry.latest_completed_stream_seq) ||
        !Number.isSafeInteger(entry.read_through_stream_seq) ||
        typeof entry.has_unread_completed_message !== "boolean" ||
        identities.has(entry.session_id)) {
      throw new Error("Session unread projection contains an invalid row.");
    }
    identities.add(entry.session_id);
    if (entry.has_unread_completed_message) unreadCount += 1;
  }
  if (unreadCount !== value.unread_session_count) {
    throw new Error("Session unread projection aggregate does not match rows.");
  }
  return value;
}

function initialSnapshot(scope) {
  return Object.freeze({
    scope,
    generation: 0,
    collection_id: null,
    collection_revision: null,
    stopped_count: null,
    core_status: "unknown",
    decoration_status: "unknown",
    rows: Object.freeze([]),
    previews: Object.freeze([]),
    unread_session_count: null,
    error: null,
  });
}

function mergeCollectionRows(snapshot, rows) {
  const decoration = new Map(
    snapshot.rows.map((row) => [row.session_id, row])
  );
  return rows.map((row) => {
    const prior = decoration.get(row.session_id);
    return prior
      ? {
          ...prior,
          ...row,
          tags: Array.isArray(row.tags) ? [...row.tags] : [],
          primary_tag_label: row.primary_tag_label ?? null,
          session_tags_error: row.session_tags_error ?? null,
          session_tag_labels_error: row.session_tag_labels_error ?? null,
        }
      : { ...row, tags: Array.isArray(row.tags) ? [...row.tags] : [], primary_tag_label: row.primary_tag_label ?? null, session_tags_error: row.session_tags_error ?? null, session_tag_labels_error: row.session_tag_labels_error ?? null };
  });
}

function mergeCollectionSnapshot(snapshot, value) {
  const rows = mergeCollectionRows(snapshot, value.rows);
  const ids = new Set(rows.map((row) => row.session_id));
  return {
    ...snapshot,
    collection_id: value.collection_id,
    collection_revision: value.revision,
    stopped_count: value.stopped_count ?? snapshot.stopped_count,
    core_status: "ready",
    rows,
    previews: snapshot.previews.filter((entry) => ids.has(entry.session_id)),
    error: null,
  };
}

function mergeCollectionDelta(snapshot, value) {
  const rows = new Map(snapshot.rows.map((row) => [row.session_id, row]));
  for (const removal of value.removals) rows.delete(removal.session_id);
  for (const row of value.upserts) {
    const prior = rows.get(row.session_id);
    if (!prior || row.row_revision > (prior.row_revision || 0)) {
      rows.set(row.session_id, {
        ...(prior || {}),
        ...row,
        tags: Array.isArray(row.tags) ? [...row.tags] : [],
        primary_tag_label: row.primary_tag_label ?? null,
          session_tags_error: row.session_tags_error ?? null,
          session_tag_labels_error: row.session_tag_labels_error ?? null,
      });
    }
  }
  const nextRows = [...rows.values()].sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === "running" ? -1 : 1;
    const time = (input) => {
      const parsed = Date.parse(input || "");
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const active = time(right.last_active_at) - time(left.last_active_at);
    if (active) return active;
    const started = time(right.started_at) - time(left.started_at);
    if (started) return started;
    return left.session_id.localeCompare(right.session_id);
  });
  const ids = new Set(nextRows.map((row) => row.session_id));
  return {
    ...snapshot,
    collection_id: value.collection_id,
    collection_revision: value.revision,
    stopped_count: value.stopped_count ?? snapshot.stopped_count,
    core_status: "ready",
    rows: nextRows,
    previews: snapshot.previews.filter((entry) => ids.has(entry.session_id)),
    error: null,
  };
}

function mergeSnapshotCore(snapshot, metadata) {
  const previews = new Map(
    snapshot.previews.map((entry) => [entry.session_id, entry])
  );
  const rows = metadata.session_rows.map((row) => ({
    ...row,
    ...(previews.get(row.session_id) || {}),
  }));
  return {
    ...snapshot,
    core_status: "ready",
    rows,
    previews: snapshot.previews.filter((entry) =>
      rows.some((row) => row.session_id === entry.session_id)
    ),
    error: null,
  };
}

function mergeSnapshotDecoration(snapshot, decoration) {
  const core = new Map(snapshot.rows.map((row) => [row.session_id, row]));
  const decorationRows = new Map(
    decoration.session_rows.map((row) => [row.session_id, row])
  );
  const previews = decoration.previews.filter((entry) =>
    core.has(entry.session_id)
  );
  const previewById = new Map(
    previews.map((entry) => [entry.session_id, entry])
  );
  const rows = snapshot.rows.map((row) => ({
    ...decorationRows.get(row.session_id),
    ...row,
    ...previewById.get(row.session_id),
    // Canonical core metadata always wins over a late decoration roster.
    session_name: row.session_name,
    agent_id: row.agent_id,
    runtime: row.runtime,
    model: row.model,
    agent_folder: row.agent_folder,
    started_at: row.started_at,
    last_active_at: row.last_active_at,
  }));
  return {
    ...snapshot,
    decoration_status: "ready",
    rows,
    previews,
    unread_session_count: decoration.unread_session_count,
    error: null,
  };
}

function mergeSnapshotUnread(snapshot, projection) {
  // P236 N1/U5: ACK projects completed-message unread only. Ordinary P032
  // preview text/checkpoints stay owned by decoration reconciliation so an
  // unread-only response cannot erase a newer unfinished-message preview.
  const unreadBySessionId = new Map(
    projection.unread_sessions.map((entry) => [entry.session_id, entry])
  );
  const merge = (entry) => {
    const unread = unreadBySessionId.get(entry.session_id);
    return unread ? {
      ...entry,
      matrix_room_id: unread.matrix_room_id,
      completed_unread_status: "ready",
      latest_completed_event_id: unread.latest_completed_event_id,
      latest_completed_stream_seq: unread.latest_completed_stream_seq,
      read_through_event_id: unread.read_through_event_id,
      read_through_stream_seq: unread.read_through_stream_seq,
      has_unread_completed_message: unread.has_unread_completed_message,
    } : entry;
  };
  return {
    ...snapshot,
    decoration_status: "ready",
    rows: snapshot.rows.map(merge),
    previews: snapshot.previews.map(merge),
    unread_session_count: projection.unread_session_count,
    error: null,
  };
}

export function createSessionDataController({
  scope,
  readMetadata,
  readDecoration,
  readCollectionSnapshot = null,
  readCollectionDelta = null,
  now = () => Date.now(),
}) {
  requiredString(scope, "scope");
  if (typeof readDecoration !== "function" ||
      (typeof readMetadata !== "function" &&
       typeof readCollectionSnapshot !== "function")) {
    throw new Error("Session data controller requires core and decoration readers.");
  }
  let generation = 0;
  let snapshot = initialSnapshot(scope);
  let metadataInFlight = null;
  let collectionDirty = false;
  let decorationInFlight = null;
  let decorationDirty = false;
  let decorationRevision = 0;
  let disposed = false;
  const listeners = new Set();

  const publish = (next) => {
    snapshot = Object.freeze({
      ...next,
      generation,
      rows: Object.freeze(next.rows.map((row) => Object.freeze({ ...row }))),
      previews: Object.freeze(
        next.previews.map((entry) => Object.freeze({ ...entry }))
      ),
      updated_at: now(),
    });
    for (const listener of listeners) listener(snapshot);
    return snapshot;
  };

  const fail = (kind, error, requestGeneration, requestRevision = null) => {
    if (
      disposed ||
      requestGeneration !== generation ||
      (requestRevision !== null && requestRevision !== decorationRevision)
    ) return snapshot;
    return publish({
      ...snapshot,
      [`${kind}_status`]: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  };

  const refreshMetadata = () => {
    if (disposed)
      return Promise.reject(new Error("Session data controller is disposed."));
    if (metadataInFlight) return metadataInFlight;
    const requestGeneration = generation;
    const versioned = typeof readCollectionSnapshot === "function";
    const request = Promise.resolve()
      .then(() => versioned ? readCollectionSnapshot() : readMetadata())
      .then(versioned ? assertSessionCollectionSnapshot : assertSessionMetadataResponse)
      .then((value) => {
        if (!disposed && requestGeneration === generation) {
          publish(versioned
            ? mergeCollectionSnapshot(snapshot, value)
            : mergeSnapshotCore(snapshot, value));
        }
        return snapshot;
      })
      .catch((error) => {
        fail("core", error, requestGeneration);
        throw error;
      })
      .finally(() => {
        if (metadataInFlight !== request) return;
        metadataInFlight = null;
        if (collectionDirty && !disposed && requestGeneration === generation) {
          collectionDirty = false;
          void reconcileCollection().catch(() => undefined);
        }
      });
    metadataInFlight = request;
    return request;
  };

  const reconcileCollection = ({ changed = false } = {}) => {
    if (disposed) return Promise.reject(new Error("Session data controller is disposed."));
    if (metadataInFlight) {
      if (changed) collectionDirty = true;
      return metadataInFlight;
    }
    if (
      typeof readCollectionDelta !== "function" ||
      !snapshot.collection_id ||
      !Number.isSafeInteger(snapshot.collection_revision)
    ) {
      return refreshMetadata();
    }
    const requestGeneration = generation;
    const requestedCollectionId = snapshot.collection_id;
    const requestedRevision = snapshot.collection_revision;
    const request = Promise.resolve()
      .then(() => readCollectionDelta({
        collectionId: requestedCollectionId,
        sinceRevision: requestedRevision,
      }))
      .then(assertSessionCollectionDelta)
      .then(async (value) => {
        if (disposed || requestGeneration !== generation) return snapshot;
        if (value.reset_required || value.collection_id !== requestedCollectionId) {
          const replacement = assertSessionCollectionSnapshot(
            await readCollectionSnapshot()
          );
          if (!disposed && requestGeneration === generation) {
            publish(mergeCollectionSnapshot(snapshot, replacement));
          }
          return snapshot;
        }
        if (value.from_revision !== requestedRevision) {
          throw new Error("Session collection delta base revision does not match.");
        }
        if (value.revision > requestedRevision) {
          publish(mergeCollectionDelta(snapshot, value));
        }
        return snapshot;
      })
      .catch((error) => {
        fail("core", error, requestGeneration);
        throw error;
      })
      .finally(() => {
        if (metadataInFlight !== request) return;
        metadataInFlight = null;
        if (collectionDirty && !disposed && requestGeneration === generation) {
          collectionDirty = false;
          void reconcileCollection().catch(() => undefined);
        }
      });
    metadataInFlight = request;
    return request;
  };

  const acceptMetadata = (value) => {
    if (disposed) throw new Error("Session data controller is disposed.");
    const metadata = assertSessionMetadataResponse(value);
    return publish(mergeSnapshotCore(snapshot, metadata));
  };

  const runDecoration = () => {
    const requestGeneration = generation;
    const requestRevision = decorationRevision;
    const roster = snapshot.rows.map((row) => row.session_id).join("\u001f");
    const request = Promise.resolve()
      .then(() => readDecoration())
      .then(assertSessionDecorationResponse)
      .then((value) => {
        const currentRoster = snapshot.rows
          .map((row) => row.session_id)
          .join("\u001f");
        if (
          !disposed &&
          requestGeneration === generation &&
          requestRevision === decorationRevision &&
          roster === currentRoster
        ) {
          publish(mergeSnapshotDecoration(snapshot, value));
        }
        return snapshot;
      })
      .catch((error) => {
        fail("decoration", error, requestGeneration, requestRevision);
        throw error;
      })
      .finally(() => {
        if (decorationInFlight !== request) return;
        decorationInFlight = null;
        if (decorationDirty && !disposed && requestGeneration === generation) {
          decorationDirty = false;
          decorationInFlight = runDecoration();
        }
      });
    return request;
  };

  const refreshDecoration = ({ changed = false } = {}) => {
    if (disposed)
      return Promise.reject(new Error("Session data controller is disposed."));
    if (decorationInFlight) {
      if (changed) decorationDirty = true;
      return decorationInFlight;
    }
    decorationDirty = false;
    decorationInFlight = runDecoration();
    return decorationInFlight;
  };

  return Object.freeze({
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (disposed) throw new Error("Session data controller is disposed.");
      listeners.add(listener);
      listener(snapshot);
      return () => listeners.delete(listener);
    },
    refreshMetadata,
    reconcileCollection,
    acceptMetadata,
    acceptUnreadProjection(value, { generation: requestGeneration } = {}) {
      if (disposed) throw new Error("Session data controller is disposed.");
      const projection = assertSessionUnreadProjectionResponse(value);
      if (requestGeneration !== generation ||
          snapshot.core_status !== "ready" ||
          snapshot.decoration_status !== "ready" ||
        (projection.collection_id !== undefined &&
          (projection.collection_id !== snapshot.collection_id ||
           projection.collection_revision !== snapshot.collection_revision))) return null;
      const currentBySessionId = new Map(
        snapshot.rows.map((row) => [row.session_id, row])
      );
      if (projection.unread_sessions.length !== currentBySessionId.size ||
          projection.unread_sessions.some((entry) => {
            const current = currentBySessionId.get(entry.session_id);
            return !current || current.matrix_room_id !== entry.matrix_room_id;
          })) return null;
      decorationRevision += 1;
      return publish(mergeSnapshotUnread(snapshot, projection));
    },
    refreshDecoration,
    refreshAll: async () => {
      await refreshMetadata();
      return refreshDecoration();
    },
    invalidate: () => refreshDecoration({ changed: true }),
    replaceScope(nextScope) {
      requiredString(nextScope, "scope");
      generation += 1;
      metadataInFlight = null;
      collectionDirty = false;
      decorationInFlight = null;
      decorationDirty = false;
      decorationRevision += 1;
      snapshot = initialSnapshot(nextScope);
      publish(snapshot);
    },
    dispose() {
      disposed = true;
      generation += 1;
      metadataInFlight = null;
      collectionDirty = false;
      decorationInFlight = null;
      decorationDirty = false;
      decorationRevision += 1;
      listeners.clear();
    },
    diagnostics: () => ({
      generation,
      listener_count: listeners.size,
      metadata_in_flight: metadataInFlight !== null,
      collection_dirty: collectionDirty,
      decoration_in_flight: decorationInFlight !== null,
      decoration_dirty: decorationDirty,
      decoration_revision: decorationRevision,
      disposed,
    }),
  });
}

// P669: a Session list write (Mark as unread) sends the collection identity it
// read. A read that just timed out or failed leaves the snapshot "failed" while
// its rows stay on screen; bring it current once instead of refusing, and when
// the Host refuses the identity as stale, re-read the collection and retry once.
export function sessionDataReadyForWrite(snapshot) {
  return (
    snapshot.core_status === "ready" &&
    snapshot.decoration_status === "ready" &&
    Boolean(snapshot.collection_id) &&
    Number.isSafeInteger(snapshot.collection_revision)
  );
}

export async function runWithCurrentSessionData(
  controller,
  action,
  { isStaleRefusal, unavailableMessage }
) {
  const current = async () => {
    await controller.reconcileCollection({ changed: true }).catch(() => undefined);
    let snapshot = controller.getSnapshot();
    for (let attempt = 0; attempt < 2 && !sessionDataReadyForWrite(snapshot); attempt += 1) {
      await controller.refreshDecoration({ changed: true }).catch(() => undefined);
      snapshot = controller.getSnapshot();
    }
    if (!sessionDataReadyForWrite(snapshot)) throw new Error(unavailableMessage);
    return snapshot;
  };
  let snapshot = controller.getSnapshot();
  if (!sessionDataReadyForWrite(snapshot)) snapshot = await current();
  try {
    return await action(snapshot);
  } catch (error) {
    if (!isStaleRefusal(error)) throw error;
    return action(await current());
  }
}

export const SESSION_DATA_CONTRACTS = Object.freeze({
  metadata: METADATA_CONTRACT,
  legacy: LEGACY_PROJECTION_CONTRACT,
  liveUnread: LIVE_UNREAD_CONTRACT,
  collectionSnapshot: COLLECTION_SNAPSHOT_CONTRACT,
  collectionDelta: COLLECTION_DELTA_CONTRACT,
});
