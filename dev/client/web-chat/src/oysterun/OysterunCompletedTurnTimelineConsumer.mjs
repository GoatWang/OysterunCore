const MAX_PENDING_COMPLETED_TURNS = 500;
const MAX_SETTLED_COMPLETED_TURNS = 500;
const MAX_DIAGNOSTIC_REPORTS = 100;

function normalizeIdentity(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function rememberBounded(map, key, value, maximum) {
  map.set(key, value);
  while (map.size > maximum) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

function completedTurnKey(roomId, providerTurnId, finalEventId) {
  return JSON.stringify([roomId, providerTurnId, finalEventId]);
}

function diagnosticKey(code, detail) {
  return JSON.stringify([
    code,
    detail.roomId || '',
    detail.providerTurnId || '',
    detail.finalEventId || '',
    detail.eventId || '',
  ]);
}

export function createOysterunCompletedTurnTimelineConsumer({
  getSyncState,
  getProjectionBinding,
  getProjection,
  getCandidate,
  onRelease,
  onInvalidate,
  onNonCanonicalTimelineEvent,
  reportDiagnostic,
}) {
  const pending = new Map();
  const settled = new Map();
  const reportedDiagnostics = new Set();
  let diagnosticReportCount = 0;
  let active = true;
  // P403 A: events delivered before the client's first SYNCING (state null,
  // or PREPARED while it catches up from its cache on open or Session switch)
  // are history the page is only now loading, not new replies: they still
  // refresh Session decoration but release no notification. Reconnect
  // catch-up (RECONNECTING/CATCHUP) comes after SYNCING and still notifies.
  let liveSyncReached = false;
  if (typeof getSyncState !== 'function') {
    throw new Error('Completed-turn timeline consumer requires getSyncState.');
  }

  const report = (code, detail, error) => {
    if (diagnosticReportCount >= MAX_DIAGNOSTIC_REPORTS) return;
    const diagnosticDetail = detail || {};
    const safeDetail = {
      roomId: normalizeIdentity(diagnosticDetail.roomId),
      providerTurnId: normalizeIdentity(diagnosticDetail.providerTurnId),
      finalEventId: normalizeIdentity(diagnosticDetail.finalEventId),
      eventId: normalizeIdentity(diagnosticDetail.eventId),
    };
    const key = diagnosticKey(code, safeDetail);
    if (reportedDiagnostics.has(key)) return;
    reportedDiagnostics.add(key);
    diagnosticReportCount += 1;
    let errorName = '';
    if (error instanceof Error) errorName = error.name;
    else if (error) errorName = 'NonError';
    try {
      reportDiagnostic?.({
        code,
        ...safeDetail,
        errorName,
      });
    } catch {
      // Diagnostics are never allowed to interrupt Matrix timeline ingestion.
    }
  };

  const invalidate = (detail, live) => {
    try {
      Promise.resolve(onInvalidate?.(live)).catch((error) => {
        report('decoration_invalidation_failed', detail, error);
      });
    } catch (error) {
      report('decoration_invalidation_failed', detail, error);
    }
  };

  const settlePendingEntry = (entry, room) => {
    if (!active || settled.has(entry.key)) {
      pending.delete(entry.key);
      return;
    }

    let finalEvent;
    try {
      finalEvent = room.findEventById(entry.finalEventId);
    } catch (error) {
      report('final_event_lookup_failed', entry, error);
      return;
    }
    if (!finalEvent) return;

    pending.delete(entry.key);
    let candidate;
    try {
      candidate = getCandidate(finalEvent, room);
    } catch (error) {
      rememberBounded(settled, entry.key, 'invalid_candidate', MAX_SETTLED_COMPLETED_TURNS);
      report('final_candidate_normalization_failed', entry, error);
      return;
    }

    const candidateRoomId = normalizeIdentity(candidate?.roomId);
    const candidateMatrixRoomId = normalizeIdentity(candidate?.matrixRoomId);
    const candidateTurnId = normalizeIdentity(candidate?.providerTurnId);
    const candidateEventId = normalizeIdentity(candidate?.eventId);
    const candidateMatrixEventId = normalizeIdentity(candidate?.matrixEventId);
    if (
      !candidate ||
      candidateRoomId !== entry.roomId ||
      candidateMatrixRoomId !== entry.roomId ||
      candidateTurnId !== entry.providerTurnId ||
      candidateEventId !== entry.finalEventId ||
      candidateMatrixEventId !== entry.finalEventId
    ) {
      rememberBounded(settled, entry.key, 'invalid_candidate', MAX_SETTLED_COMPLETED_TURNS);
      report('final_candidate_identity_mismatch', entry);
      return;
    }

    rememberBounded(settled, entry.key, 'released', MAX_SETTLED_COMPLETED_TURNS);
    try {
      Promise.resolve(onRelease(candidate, entry.generation)).catch((error) => {
        report('notification_release_failed', entry, error);
      });
    } catch (error) {
      report('notification_release_failed', entry, error);
    }
  };

  const reconcileMaterializedEvent = (mEvent, room) => {
    const eventId = normalizeIdentity(mEvent.getId?.());
    if (!eventId) return;
    [...pending.values()].forEach((entry) => {
      if (entry.roomId === room.roomId && entry.finalEventId === eventId) {
        settlePendingEntry(entry, room);
      }
    });
  };

  const handleCanonicalTimelineEvent = (mEvent, room, projectionBinding, releaseAllowed) => {
    reconcileMaterializedEvent(mEvent, room);

    let projection;
    try {
      projection = getProjection(mEvent);
    } catch (error) {
      report(
        'completed_turn_projection_invalid',
        { roomId: room.roomId, eventId: mEvent.getId?.() },
        error
      );
      return;
    }
    if (!projection) return;

    const detail = {
      roomId: room.roomId,
      providerTurnId: projection.provider_turn_id,
      finalEventId: projection.final_notifiable_event_id,
      eventId: mEvent.getId?.(),
    };
    invalidate(detail, releaseAllowed);
    if (
      !releaseAllowed ||
      projection.successful !== true ||
      projection.conflict === true ||
      !normalizeIdentity(projection.final_notifiable_event_id)
    )
      return;

    const providerTurnId = normalizeIdentity(projection.provider_turn_id);
    const finalEventId = normalizeIdentity(projection.final_notifiable_event_id);
    const roomId = normalizeIdentity(room.roomId);
    if (!providerTurnId || !roomId) {
      report('completed_turn_projection_identity_missing', detail);
      return;
    }

    const key = completedTurnKey(roomId, providerTurnId, finalEventId);
    if (settled.has(key)) return;
    if (!pending.has(key) && pending.size >= MAX_PENDING_COMPLETED_TURNS) {
      const oldest = pending.keys().next().value;
      if (oldest) {
        const evicted = pending.get(oldest);
        pending.delete(oldest);
        report('pending_completed_turn_evicted', evicted || {});
      }
    }
    const entry = {
      key,
      roomId,
      providerTurnId,
      finalEventId,
      eventId: normalizeIdentity(mEvent.getId?.()),
      generation: normalizeIdentity(projectionBinding.generation),
    };
    pending.set(key, entry);
    settlePendingEntry(entry, room);
  };

  const handleTimelineEvent = (...args) => {
    if (!active) return;
    const [mEvent, room, toStartOfTimeline, removed, data] = args;
    try {
      if (!room || !data?.liveEvent || toStartOfTimeline || removed || room.isSpaceRoom()) return;
    } catch (error) {
      report(
        'timeline_event_filter_failed',
        {
          roomId: room?.roomId,
          eventId: mEvent?.getId?.(),
        },
        error
      );
      return;
    }

    if (!liveSyncReached) {
      try {
        liveSyncReached = getSyncState() === 'SYNCING';
      } catch (error) {
        report('sync_state_read_failed', { roomId: room.roomId, eventId: mEvent.getId?.() }, error);
      }
    }

    let projectionBinding;
    try {
      projectionBinding = getProjectionBinding();
    } catch (error) {
      report(
        'projection_binding_failed',
        {
          roomId: room.roomId,
          eventId: mEvent.getId?.(),
        },
        error
      );
      return;
    }

    if (projectionBinding?.mode === 'canonical') {
      try {
        handleCanonicalTimelineEvent(mEvent, room, projectionBinding, liveSyncReached);
      } catch (error) {
        report(
          'canonical_timeline_consumer_failed',
          {
            roomId: room.roomId,
            eventId: mEvent.getId?.(),
          },
          error
        );
      }
      return;
    }

    if (!liveSyncReached) return;
    try {
      onNonCanonicalTimelineEvent?.(...args);
    } catch (error) {
      report(
        'legacy_timeline_consumer_failed',
        {
          roomId: room.roomId,
          eventId: mEvent.getId?.(),
        },
        error
      );
    }
  };

  return {
    handleTimelineEvent,
    dispose() {
      active = false;
      pending.clear();
      settled.clear();
      reportedDiagnostics.clear();
    },
    getPendingCount() {
      return pending.size;
    },
    getSettledCount() {
      return settled.size;
    },
  };
}

export function attachOysterunCompletedTurnTimelineConsumer({ emitter, eventName, ...options }) {
  const consumer = createOysterunCompletedTurnTimelineConsumer(options);
  emitter.on(eventName, consumer.handleTimelineEvent);
  let attached = true;
  return {
    ...consumer,
    dispose() {
      if (attached) {
        attached = false;
        emitter.removeListener(eventName, consumer.handleTimelineEvent);
      }
      consumer.dispose();
    },
  };
}
