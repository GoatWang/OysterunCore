import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { MatrixClient } from 'matrix-js-sdk/lib/client';
import type { MatrixEvent } from 'matrix-js-sdk/lib/models/event';
import { RoomEvent } from 'matrix-js-sdk/lib/models/room';
import { useMatrixClient } from '../app/hooks/useMatrixClient';
import { MessageEvent } from '../types/matrix/room';
import {
  OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT,
  OYSTERUN_TRAFFIC_LIMIT_EVENT,
  isOysterunTrafficLimitActive,
  isOysterunTrafficLimitError,
} from './oysterunTrafficLimit';
import {
  getOysterunCommittedMatrixBootstrap,
  getOysterunHost2IntakeProof,
  getOysterunHostSessionRouteSearch,
  getOysterunHostSessionSnapshot,
  getOysterunSessionDataSnapshot,
  recordOysterunCancelControlProof,
  subscribeOysterunRouteCOptimisticProviderResponding,
  subscribeOysterunSessionData,
  type OysterunSessionDataView,
  type OysterunHost2IntakeProof,
  type OysterunHostSessionSnapshotResponse,
  type OysterunRouteCOptimisticProviderRespondingEvent,
} from './OysterunHostClient';
import {
  getOysterunSemanticPayload,
  isOysterunProviderCompletionMarkerPayload,
  type OysterunSemanticPayload,
} from './OysterunSemanticRenderer';
import {
  isOysterunUserPromptContent,
  reconcileOysterunHost2CancelControls,
  type OysterunHost2CancelProofRead,
  isOysterunHost2CancelableProof,
  isOysterunHost2CancelPollingTerminalProof,
  isOysterunProviderLifecycleActive,
  isOysterunProviderLifecycleTerminal,
  selectOysterunRouteCRespondingState,
  selectPollingDelayMs,
  selectRestorableRawLifecycle,
  type OysterunHost2CancelControlState,
  type OysterunMessageLifecycleRawStatus,
  type OysterunMessageLifecycleSemanticActivity,
  type OysterunRouteCRespondingState,
} from './OysterunMessageLifecycleSelectors';

const OYSTERUN_ROUTE_C_SNAPSHOT_TRANSIENT_FAILURE_LIMIT = 3;
const OYSTERUN_SEMANTIC_TERMINAL_TYPES = new Set(['message.assistant', 'control.outcome']);
const OYSTERUN_SEMANTIC_ACTIVE_TYPES = new Set([
  'thinking.reasoning',
  'tool.call',
  'tool.update',
  'tool.output',
  'tool.result',
  'tool.failure',
  'control.request',
]);
const OYSTERUN_HOST2_CANCEL_POLL_MIN_MS = 750;
const OYSTERUN_HOST2_CANCEL_POLL_MAX_MS = 5000;
const OYSTERUN_HOST2_CANCEL_MAX_HIDDEN_POLLS = 8;
const OYSTERUN_MESSAGE_LIFECYCLE_TERMINAL_TTL_MS = 30 * 60 * 1000;
const OYSTERUN_MESSAGE_LIFECYCLE_MAX_TERMINAL_RECORDS = 256;

type Room = any;
type OysterunRouteCTimelineEventHandler = (
  mEvent: MatrixEvent,
  eventRoom: Room | undefined,
  toStartOfTimeline: boolean | undefined,
  removed: boolean,
  data: { liveEvent?: boolean }
) => void;
type OysterunRouteCRoomEventHandler = (event: MatrixEvent, room: Room) => void;

type OysterunMessageLifecycleCacheRecord = OysterunMessageLifecycleRawStatus & {
  cacheKey: string;
  lastSeenAt: number;
  terminalAt?: number;
};

type OysterunHost2ProofCacheRecord = {
  cacheKey: string;
  roomId: string;
  eventId: string;
  proof: OysterunHost2IntakeProof;
  lastSeenAt: number;
  terminalAt?: number;
};

const rawLifecycleCache = new Map<string, OysterunMessageLifecycleCacheRecord>();
const rawHost2ProofCache = new Map<string, OysterunHost2ProofCacheRecord>();

function lifecycleCacheKey(roomId: string, sessionId?: string): string {
  return `${sessionId || 'no-session'}\u001f${roomId}`;
}

function host2ProofCacheKey(roomId: string, eventId: string, sessionId?: string): string {
  return `${sessionId || 'no-session'}\u001f${roomId}\u001f${eventId}`;
}

function pruneTerminalRecords<T extends { terminalAt?: number; lastSeenAt: number }>(
  cache: Map<string, T>,
  now = Date.now()
): void {
  for (const [key, record] of cache.entries()) {
    if (
      record.terminalAt !== undefined &&
      now - record.terminalAt > OYSTERUN_MESSAGE_LIFECYCLE_TERMINAL_TTL_MS
    ) {
      cache.delete(key);
    }
  }
  const terminalRecords = [...cache.entries()]
    .filter(([, record]) => record.terminalAt !== undefined)
    .sort(([, a], [, b]) => a.lastSeenAt - b.lastSeenAt);
  while (terminalRecords.length > OYSTERUN_MESSAGE_LIFECYCLE_MAX_TERMINAL_RECORDS) {
    const [oldestKey] = terminalRecords.shift()!;
    cache.delete(oldestKey);
  }
}

function rememberRawLifecycle(rawLifecycle: OysterunMessageLifecycleRawStatus): void {
  const now = Date.now();
  const cacheKey = lifecycleCacheKey(rawLifecycle.roomId, rawLifecycle.sessionId);
  rawLifecycleCache.set(cacheKey, {
    ...rawLifecycle,
    cacheKey,
    lastSeenAt: now,
    terminalAt: isOysterunProviderLifecycleTerminal(rawLifecycle.providerLifecycle)
      ? now
      : undefined,
  });
  pruneTerminalRecords(rawLifecycleCache, now);
}

export function rememberOysterunHost2IntakeProof({
  roomId,
  eventId,
  sessionId,
  proof,
}: {
  roomId: string;
  eventId: string;
  sessionId?: string;
  proof: OysterunHost2IntakeProof;
}): void {
  const now = Date.now();
  const cacheKey = host2ProofCacheKey(roomId, eventId, sessionId);
  rawHost2ProofCache.set(cacheKey, {
    cacheKey,
    roomId,
    eventId,
    proof,
    lastSeenAt: now,
    terminalAt: isOysterunHost2CancelPollingTerminalProof(proof, eventId) ? now : undefined,
  });
  pruneTerminalRecords(rawHost2ProofCache, now);
}

function getOysterunHostSessionIdFromRouteSearch(routeSearch: string | undefined): string {
  if (!routeSearch) {
    throw new Error('Route C lifecycle cache requires a query-bound Host session.');
  }
  const params = new URLSearchParams(routeSearch);
  const sessionId = params.get('session_id')?.trim() || params.get('host_session_id')?.trim();
  if (!sessionId) {
    throw new Error('Route C lifecycle cache missing session_id or host_session_id.');
  }
  return sessionId;
}

// P408 follow-up: the Host Session that owns this Chat room. A Session switch commits the new Session's bootstrap
// and renders its Chat before the address bar changes (ClientRoot commitTarget), so during that render the route
// still names the previous Session; the committed binding of this room is used first, the route otherwise.
function getOysterunRouteCSessionIdForRoom(roomId: string, routeSearch: string | undefined): string {
  const committed = getOysterunCommittedMatrixBootstrap();
  if (committed?.binding.matrix_room_id === roomId) return committed.binding.host_session_id;
  return getOysterunHostSessionIdFromRouteSearch(routeSearch);
}

function isOysterunRouteCUserTextEvent(mx: MatrixClient, mEvent: MatrixEvent): boolean {
  const eventId = mEvent.getId();
  const content = mEvent.getContent();
  return (
    Boolean(eventId?.startsWith('$')) &&
    mEvent.getType() === MessageEvent.RoomMessage &&
    mEvent.getSender() === mx.getUserId() &&
    !getOysterunSemanticPayload(content) &&
    isOysterunUserPromptContent(content)
  );
}

// P502: the latest user message the Host wrote into the room (CLI / Host API, another Session, callback result,
// Loop, Scheduler, Telegram). This page did not send it, so a new one wakes the Host read as the page's own send does.
function getOysterunRouteCHostUserMessageEventId(room: Room): string {
  const liveEvents = room.getLiveTimeline().getEvents() as MatrixEvent[];
  for (let eventIndex = liveEvents.length - 1; eventIndex >= 0; eventIndex -= 1) {
    const eventId = liveEvents[eventIndex].getId();
    const payload = getOysterunSemanticPayload(liveEvents[eventIndex].getContent());
    const semanticType = payload?.semantic_type ?? payload?.semantic_category;
    if (eventId?.startsWith('$') && semanticType === 'message.user') return eventId;
  }
  return '';
}

// P502: whether the Sessions collection row of this Session says a turn or other provider work is active (the
// signal the sidebar "Typing" badge shows; pushed by the Host for every provider).
function isOysterunSessionRowProviderActive(view: OysterunSessionDataView, sessionId: string): boolean {
  return view.session_rows.some(
    (row) => row.session_id === sessionId && row.provider_lifecycle_active === true
  );
}

function normalizedOysterunLabel(value: string | null | undefined): string | undefined {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) return undefined;
  if (normalized.toLowerCase() === 'codex') return 'Codex';
  if (normalized.toLowerCase() === 'claude') return 'Claude';
  return normalized;
}

function normalizedOysterunSemanticValue(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function isOysterunRouteCTerminalSemantic(
  payload: OysterunSemanticPayload,
  semanticType: string
): boolean {
  if (OYSTERUN_SEMANTIC_TERMINAL_TYPES.has(semanticType)) return true;
  if (isOysterunProviderCompletionMarkerPayload(payload)) return true;
  if (semanticType !== 'session_lifecycle') return false;
  const lifecycle = normalizedOysterunSemanticValue(
    payload.lifecycle ?? payload.semantic_lifecycle
  );
  if (lifecycle === 'completed') return true;
  return normalizedOysterunSemanticValue(payload.body) === 'Provider turn completed.';
}

function getOysterunTypingDisplayName(payload: OysterunSemanticPayload): string | undefined {
  return (
    normalizedOysterunLabel(payload.matrix_event_sender_display_name) ??
    normalizedOysterunLabel(payload.provider) ??
    normalizedOysterunLabel(payload.provider_id) ??
    normalizedOysterunLabel(payload.actor)
  );
}

function semanticPayloadTargetsSourceUserEvent(
  payload: OysterunSemanticPayload,
  sourceUserEventId: string
): boolean {
  return (
    payload.source_user_event_id === sourceUserEventId ||
    payload.target_user_event_id === sourceUserEventId ||
    payload.target_event_id === sourceUserEventId
  );
}

function getOysterunRouteCTypingActivity(
  mx: MatrixClient,
  room: Room
): OysterunMessageLifecycleSemanticActivity | undefined {
  const liveEvents = room.getLiveTimeline().getEvents() as MatrixEvent[];
  let latestUserIndex = -1;
  let latestUserEvent: MatrixEvent | undefined;
  for (let eventIndex = liveEvents.length - 1; eventIndex >= 0; eventIndex -= 1) {
    const candidateEvent = liveEvents[eventIndex];
    if (isOysterunRouteCUserTextEvent(mx, candidateEvent)) {
      latestUserIndex = eventIndex;
      latestUserEvent = candidateEvent;
      break;
    }
  }
  const sourceUserEventId = latestUserEvent?.getId();
  if (!sourceUserEventId || latestUserIndex < 0) return undefined;

  let latestSourceBoundSemanticType: string | undefined;
  let semanticActiveAfterUser = false;
  let sourceBoundTerminalAfterUser = false;
  let displayName = 'Agent';
  let latestSemanticType: string | undefined;
  liveEvents.slice(latestUserIndex + 1).forEach((mEvent) => {
    const payload = getOysterunSemanticPayload(mEvent.getContent());
    const semanticType = payload?.semantic_type ?? payload?.semantic_category;
    if (!payload || !semanticType) return;
    const sourceBound = semanticPayloadTargetsSourceUserEvent(payload, sourceUserEventId);
    if (!sourceBound) return;
    latestSemanticType = semanticType;
    latestSourceBoundSemanticType = semanticType;
    if (isOysterunRouteCTerminalSemantic(payload, semanticType)) {
      semanticActiveAfterUser = false;
      sourceBoundTerminalAfterUser = true;
      return;
    }
    if (OYSTERUN_SEMANTIC_ACTIVE_TYPES.has(semanticType)) {
      semanticActiveAfterUser = true;
      sourceBoundTerminalAfterUser = false;
      displayName = getOysterunTypingDisplayName(payload) ?? displayName;
    }
  });

  return {
    sourceUserEventId,
    displayName,
    semanticActiveAfterUser,
    fallbackFinalResultForSource: latestSourceBoundSemanticType
      ? sourceBoundTerminalAfterUser
      : false,
    latestSemanticType,
  };
}

export function useOysterunRouteCRespondingState(room: Room): OysterunRouteCRespondingState {
  const mx = useMatrixClient();
  const routeCSessionSearch = getOysterunHostSessionRouteSearch();
  const routeCChatShell = Boolean(routeCSessionSearch);
  const [timelineVersion, setTimelineVersion] = useState(0);
  const [lifecyclePollingWakeVersion, setLifecyclePollingWakeVersion] = useState(0);
  // P408 follow-up: a warm switch back mounts this view again; start from the lifecycle last shown for this room and
  // Session while it is still current (see selectRestorableRawLifecycle), then refresh from the Host as before.
  const [rawLifecycle, setRawLifecycle] = useState<OysterunMessageLifecycleRawStatus>(() => {
    if (!routeCChatShell) return { roomId: room.roomId };
    const sessionId = getOysterunRouteCSessionIdForRoom(room.roomId, routeCSessionSearch);
    const restored = selectRestorableRawLifecycle(
      rawLifecycleCache.get(lifecycleCacheKey(room.roomId, sessionId)),
      room.roomId,
      sessionId,
      getOysterunRouteCTypingActivity(mx, room)
    );
    return restored ?? { roomId: room.roomId };
  });
  const rawLifecycleRef = useRef<OysterunMessageLifecycleRawStatus>(rawLifecycle);
  const optimisticRef = useRef<OysterunRouteCOptimisticProviderRespondingEvent | undefined>();
  const semanticPollingWakeKeyRef = useRef('');
  const optimisticPollingWakeKeyRef = useRef('');

  useEffect(() => {
    rawLifecycleRef.current = rawLifecycle;
  }, [rawLifecycle]);

  useEffect(() => {
    if (!routeCChatShell) return undefined;
    const bumpTimelineVersion = () => setTimelineVersion((current) => current + 1);
    const handleTimelineEvent: OysterunRouteCTimelineEventHandler = (
      mEvent,
      eventRoom,
      toStartOfTimeline,
      removed,
      data
    ) => {
      if (eventRoom?.roomId !== room.roomId || !data.liveEvent) return;
      bumpTimelineVersion();
    };
    const handleLocalEcho: OysterunRouteCRoomEventHandler = (event, r) => {
      if (r.roomId !== room.roomId) return;
      bumpTimelineVersion();
    };
    const handleRedaction: OysterunRouteCRoomEventHandler = (event, r) => {
      if (r.roomId !== room.roomId) return;
      bumpTimelineVersion();
    };

    room.on(RoomEvent.Timeline, handleTimelineEvent);
    room.on(RoomEvent.LocalEchoUpdated, handleLocalEcho);
    room.on(RoomEvent.Redaction, handleRedaction);
    return () => {
      room.removeListener(RoomEvent.Timeline, handleTimelineEvent);
      room.removeListener(RoomEvent.LocalEchoUpdated, handleLocalEcho);
      room.removeListener(RoomEvent.Redaction, handleRedaction);
    };
  }, [room, routeCChatShell]);

  const routeCSessionId = routeCChatShell
    ? getOysterunRouteCSessionIdForRoom(room.roomId, routeCSessionSearch)
    : undefined;
  const semanticActivity = useMemo(
    () => (routeCChatShell ? getOysterunRouteCTypingActivity(mx, room) : undefined),
    [mx, room, routeCChatShell, timelineVersion]
  );
  const semanticActivityRef = useRef(semanticActivity);

  useEffect(() => {
    semanticActivityRef.current = semanticActivity;
    if (!routeCChatShell || !routeCSessionId) return;
    const semanticPollingWakeKey = semanticActivity
      ? [
          semanticActivity.sourceUserEventId || '',
          semanticActivity.semanticActiveAfterUser === true ? 'active' : 'inactive',
          semanticActivity.fallbackFinalResultForSource === true ? 'terminal' : 'open',
        ].join('\u001f')
      : '';
    if (semanticPollingWakeKeyRef.current !== semanticPollingWakeKey) {
      semanticPollingWakeKeyRef.current = semanticPollingWakeKey;
      setLifecyclePollingWakeVersion((current) => current + 1);
    }
    setRawLifecycle((current) => {
      const next = {
        ...current,
        roomId: room.roomId,
        sessionId: routeCSessionId,
        semanticActivity,
      };
      rawLifecycleRef.current = next;
      rememberRawLifecycle(next);
      return next;
    });
  }, [room.roomId, routeCChatShell, routeCSessionId, semanticActivity]);

  // P502: a Host-written user message starts a turn this page did not send; read the Host at once. The value at
  // mount is not a wake: the mount reads the Host anyway.
  const hostUserMessageEventId = useMemo(
    () => (routeCChatShell ? getOysterunRouteCHostUserMessageEventId(room) : ''),
    [room, routeCChatShell, timelineVersion]
  );
  const hostUserMessageWakeKeyRef = useRef(hostUserMessageEventId);
  useEffect(() => {
    if (hostUserMessageWakeKeyRef.current === hostUserMessageEventId) return;
    hostUserMessageWakeKeyRef.current = hostUserMessageEventId;
    if (hostUserMessageEventId) setLifecyclePollingWakeVersion((current) => current + 1);
  }, [hostUserMessageEventId]);

  // P502: the shown Session's collection row turning active (pushed by the Host) also wakes the read. It covers a
  // turn whose user message arrived before the Host marked it active, and provider work without a user message.
  useEffect(() => {
    if (!routeCChatShell || !routeCSessionId) return undefined;
    let rowActive = isOysterunSessionRowProviderActive(getOysterunSessionDataSnapshot(), routeCSessionId);
    return subscribeOysterunSessionData((view) => {
      const nextRowActive = isOysterunSessionRowProviderActive(view, routeCSessionId);
      if (nextRowActive && !rowActive) setLifecyclePollingWakeVersion((current) => current + 1);
      rowActive = nextRowActive;
    });
  }, [routeCChatShell, routeCSessionId]);

  useEffect(() => {
    if (!routeCChatShell) return undefined;
    return subscribeOysterunRouteCOptimisticProviderResponding((detail) => {
      if (detail.roomId !== room.roomId) return;
      if (detail.sessionId && routeCSessionId && detail.sessionId !== routeCSessionId) return;
      const nextOptimistic = detail.status === 'accepted' ? detail : undefined;
      optimisticRef.current = nextOptimistic;
      const optimisticPollingWakeKey = nextOptimistic?.clientRequestId || '';
      if (
        optimisticPollingWakeKey &&
        optimisticPollingWakeKeyRef.current !== optimisticPollingWakeKey
      ) {
        optimisticPollingWakeKeyRef.current = optimisticPollingWakeKey;
        setLifecyclePollingWakeVersion((current) => current + 1);
      }
      setRawLifecycle((current) => {
        const next = {
          ...current,
          roomId: room.roomId,
          sessionId: routeCSessionId,
          optimistic: nextOptimistic,
          semanticActivity: semanticActivityRef.current,
        };
        rawLifecycleRef.current = next;
        rememberRawLifecycle(next);
        return next;
      });
    });
  }, [room.roomId, routeCChatShell, routeCSessionId]);

  useEffect(() => {
    if (!routeCChatShell || !routeCSessionId) {
      const next = { roomId: room.roomId };
      rawLifecycleRef.current = next;
      setRawLifecycle(next);
      return undefined;
    }

    let stopped = false;
    let inFlight = false;
    let generation = 0;
    let transientFailureCount = 0;
    let timerId: number | undefined;
    const scheduleNextRefresh = () => {
      if (stopped || document.visibilityState !== 'visible') return;
      const delayMs = selectPollingDelayMs(rawLifecycleRef.current);
      if (delayMs !== undefined) {
        timerId = window.setTimeout(refreshCanonicalLifecycle, delayMs);
      }
    };
    const applyRawLifecycle = (
      snapshot: OysterunHostSessionSnapshotResponse | undefined,
      nextTransientFailureCount: number
    ) => {
      const next: OysterunMessageLifecycleRawStatus = {
        roomId: room.roomId,
        sessionId: routeCSessionId,
        snapshot,
        providerLifecycle: snapshot?.provider_lifecycle,
        optimistic: optimisticRef.current,
        semanticActivity: semanticActivityRef.current,
        transientFailureCount: nextTransientFailureCount,
      };
      rawLifecycleRef.current = next;
      rememberRawLifecycle(next);
      setRawLifecycle(next);
    };
    const refreshCanonicalLifecycle = async () => {
      if (inFlight || stopped || isOysterunTrafficLimitActive()) return;
      inFlight = true;
      const requestGeneration = generation + 1;
      generation = requestGeneration;
      try {
        const previousSnapshot = rawLifecycleRef.current.snapshot;
        const response = await getOysterunHostSessionSnapshot({
          sessionId: routeCSessionId,
          knownRevision: previousSnapshot?.revision,
        });
        inFlight = false;
        if (stopped || requestGeneration !== generation) return;
        transientFailureCount = 0;
        const snapshot =
          response.unchanged === true && previousSnapshot ? previousSnapshot : response;
        if (
          isOysterunProviderLifecycleActive(snapshot.provider_lifecycle) ||
          isOysterunProviderLifecycleTerminal(snapshot.provider_lifecycle)
        ) {
          optimisticRef.current = undefined;
        }
        applyRawLifecycle(snapshot, transientFailureCount);
        scheduleNextRefresh();
      } catch (err) {
        inFlight = false;
        if (stopped || requestGeneration !== generation) return;
        if (isOysterunTrafficLimitError(err) || isOysterunTrafficLimitActive()) {
          if (timerId !== undefined) {
            window.clearTimeout(timerId);
            timerId = undefined;
          }
          return;
        }
        transientFailureCount += 1;
        const snapshot =
          transientFailureCount >= OYSTERUN_ROUTE_C_SNAPSHOT_TRANSIENT_FAILURE_LIMIT
            ? undefined
            : rawLifecycleRef.current.snapshot;
        applyRawLifecycle(snapshot, transientFailureCount);
        scheduleNextRefresh();
      }
    };
    const handleTrafficLimit = () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        timerId = undefined;
      }
    };
    const handleTrafficLimitCleared = () => {
      if (!stopped && document.visibilityState === 'visible') {
        void refreshCanonicalLifecycle();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        if (timerId !== undefined) {
          window.clearTimeout(timerId);
          timerId = undefined;
        }
        return;
      }
      if (!isOysterunTrafficLimitActive()) {
        void refreshCanonicalLifecycle();
      }
    };

    applyRawLifecycle(rawLifecycleRef.current.snapshot, transientFailureCount);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, handleTrafficLimit);
      window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, handleTrafficLimitCleared);
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (document.visibilityState === 'visible' && !isOysterunTrafficLimitActive()) {
      void refreshCanonicalLifecycle();
    }
    return () => {
      stopped = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, handleTrafficLimit);
        window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, handleTrafficLimitCleared);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    lifecyclePollingWakeVersion,
    room.roomId,
    routeCChatShell,
    routeCSessionId,
  ]);

  return selectOysterunRouteCRespondingState(rawLifecycle);
}

export function useOysterunHost2CancelControls({
  roomId,
  candidateEventIds,
  relatedPollingAllowed,
}: {
  roomId: string;
  candidateEventIds: string[];
  relatedPollingAllowed: boolean;
}): {
  cancelControlsByEventId: Record<string, OysterunHost2CancelControlState>;
  setCancelControlsByEventId: Dispatch<
    SetStateAction<Record<string, OysterunHost2CancelControlState>>
  >;
} {
  const [cancelControlsByEventId, setCancelControlsByEventId] = useState<
    Record<string, OysterunHost2CancelControlState>
  >({});
  useOysterunHost2CancelControlPolling({
    roomId,
    candidateEventIds,
    relatedPollingAllowed,
    setCancelControlsByEventId,
  });
  return { cancelControlsByEventId, setCancelControlsByEventId };
}

// P511: a proof read that has not answered after this long counts as no answer for
// this round (the next round asks again); one slow read never holds up the others.
const OYSTERUN_HOST2_CANCEL_READ_DEADLINE_MS = 10_000;

function readOysterunHost2CancelProof(
  roomId: string,
  eventId: string
): Promise<OysterunHost2CancelProofRead> {
  let timer: number | undefined;
  const deadline = new Promise<OysterunHost2CancelProofRead>((resolve) => {
    timer = window.setTimeout(
      () => resolve({ eventId, answered: false }),
      OYSTERUN_HOST2_CANCEL_READ_DEADLINE_MS
    );
  });
  const read = getOysterunHost2IntakeProof({ roomId, eventId }).then(
    (response): OysterunHost2CancelProofRead => {
      rememberOysterunHost2IntakeProof({
        roomId,
        eventId,
        sessionId: response.proof.host_session_id || undefined,
        proof: response.proof,
      });
      return { eventId, answered: true, proof: response.proof };
    },
    (): OysterunHost2CancelProofRead => ({ eventId, answered: false })
  );
  return Promise.race([read, deadline]).finally(() => window.clearTimeout(timer));
}

export function useOysterunHost2CancelControlPolling({
  roomId,
  candidateEventIds,
  relatedPollingAllowed,
  wakeKey = '',
  setCancelControlsByEventId,
}: {
  roomId: string;
  candidateEventIds: string[];
  relatedPollingAllowed: boolean;
  // P511: a change (interrupt, control outcome, a turn starting or ending) reads every candidate again at once.
  wakeKey?: string;
  setCancelControlsByEventId: Dispatch<
    SetStateAction<Record<string, OysterunHost2CancelControlState>>
  >;
}): void {
  const candidateEventIdsKey = candidateEventIds.join('\u001f');

  useEffect(() => {
    if (relatedPollingAllowed === false) {
      setCancelControlsByEventId({});
      return undefined;
    }
    const eventIds = candidateEventIdsKey ? candidateEventIdsKey.split('\u001f') : [];
    // Messages no longer candidates lose their control at once (P511).
    setCancelControlsByEventId((current) => reconcileOysterunHost2CancelControls(current, eventIds, []));
    if (!eventIds.length) return undefined;
    let stopped = false;
    let inFlight = false;
    let retryDelayMs = OYSTERUN_HOST2_CANCEL_POLL_MIN_MS;
    let timerId: number | undefined;
    const settledEventIds = new Set<string>();
    const hiddenPollCountsByEventId = new Map<string, number>();

    function scheduleNextRefresh() {
      if (stopped || document.visibilityState !== 'visible' || isOysterunTrafficLimitActive()) return;
      const hasActiveCandidate = eventIds.some((eventId) => !settledEventIds.has(eventId));
      if (!hasActiveCandidate) return;
      timerId = window.setTimeout(refreshCancelControls, retryDelayMs);
    }

    async function refreshCancelControls() {
      if (stopped || inFlight || isOysterunTrafficLimitActive()) return;
      const activeCandidateEventIds = eventIds.filter((eventId) => !settledEventIds.has(eventId));
      if (!activeCandidateEventIds.length) return;
      inFlight = true;
      const reads = await Promise.all(
        activeCandidateEventIds.map((eventId) => readOysterunHost2CancelProof(roomId, eventId))
      );
      inFlight = false;
      if (stopped || isOysterunTrafficLimitActive()) return;
      let visibleCandidateCount = 0;
      reads.forEach((read) => {
        // No answer: ask again next round; only a proof settles a message.
        if (!read.answered) return;
        if (isOysterunHost2CancelableProof(read.proof, read.eventId)) {
          visibleCandidateCount += 1;
          hiddenPollCountsByEventId.delete(read.eventId);
          return;
        }
        if (isOysterunHost2CancelPollingTerminalProof(read.proof, read.eventId)) {
          settledEventIds.add(read.eventId);
          return;
        }
        const hiddenPollCount = (hiddenPollCountsByEventId.get(read.eventId) ?? 0) + 1;
        hiddenPollCountsByEventId.set(read.eventId, hiddenPollCount);
        if (hiddenPollCount >= OYSTERUN_HOST2_CANCEL_MAX_HIDDEN_POLLS) {
          settledEventIds.add(read.eventId);
        }
      });
      setCancelControlsByEventId((current) =>
        reconcileOysterunHost2CancelControls(current, eventIds, reads, (eventId, proof) =>
          recordOysterunCancelControlProof(
            {
              target_user_event_id: eventId,
              target_user_event_id_hash: proof.source_user_event_id_raw_hash,
              host_session_id: proof.host_session_id,
              matrix_room_id: proof.matrix_room_id,
              host2_intake_state_before_click: proof.host2_intake_state,
              cancelable_before_click: proof.cancelable === true,
              agent_turn_started_before_click: proof.agent_turn_started === true,
              cancel_control_selector: 'data-testid:oysterun-routec-host2-cancel-button',
              cancel_control_owner: 'oysterun-app',
              same_event_both_canceled_and_started: proof.same_event_both_canceled_and_started === true,
            },
            'visible_before_click'
          )
        )
      );
      retryDelayMs =
        visibleCandidateCount > 0 || reads.some((read) => !read.answered)
          ? OYSTERUN_HOST2_CANCEL_POLL_MIN_MS
          : Math.min(retryDelayMs * 2, OYSTERUN_HOST2_CANCEL_POLL_MAX_MS);
      scheduleNextRefresh();
    }

    function handleTrafficLimit() {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        timerId = undefined;
      }
    }

    function handleTrafficLimitCleared() {
      if (!stopped && document.visibilityState === 'visible') {
        void refreshCancelControls();
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState !== 'visible') {
        if (timerId !== undefined) {
          window.clearTimeout(timerId);
          timerId = undefined;
        }
        return;
      }
      if (!isOysterunTrafficLimitActive()) {
        void refreshCancelControls();
      }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, handleTrafficLimit);
      window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, handleTrafficLimitCleared);
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (document.visibilityState === 'visible' && !isOysterunTrafficLimitActive()) {
      void refreshCancelControls();
    }
    return () => {
      stopped = true;
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, handleTrafficLimit);
        window.removeEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, handleTrafficLimitCleared);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [roomId, candidateEventIdsKey, relatedPollingAllowed, wakeKey]);
}
