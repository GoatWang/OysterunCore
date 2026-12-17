import type {
  OysterunClaudeBackgroundWork,
  OysterunHost2IntakeProof,
  OysterunHostSessionSnapshotResponse,
  OysterunRouteCOptimisticProviderRespondingEvent,
  OysterunRouteCProviderLifecycle,
} from './OysterunHostClient';

const OYSTERUN_OPEN_OUTBOX_STATES = new Set(['queued', 'dispatching', 'running']);
const OYSTERUN_TERMINAL_OUTBOX_STATES = new Set([
  'completed',
  'failed',
  'interrupted',
  'canceled',
  'ambiguous',
  'stalled',
]);
const OYSTERUN_ROUTE_C_OPTIMISTIC_RESPONDING_TTL_MS = 30000;

export type OysterunMessageLifecycleSemanticActivity = {
  sourceUserEventId: string;
  displayName: string;
  semanticActiveAfterUser: boolean;
  fallbackFinalResultForSource: boolean;
  latestSemanticType?: string;
};

export type OysterunMessageLifecycleRawStatus = {
  roomId: string;
  sessionId?: string;
  snapshot?: OysterunHostSessionSnapshotResponse;
  providerLifecycle?: OysterunRouteCProviderLifecycle;
  optimistic?: OysterunRouteCOptimisticProviderRespondingEvent;
  semanticActivity?: OysterunMessageLifecycleSemanticActivity;
  transientFailureCount?: number;
};

export type OysterunRouteCRespondingState = {
  rawLifecycle: OysterunMessageLifecycleRawStatus;
  agentResponding: boolean;
  retrySuffix?: string;
  displayName?: string;
  sourceUserEventId?: string;
  host2IntakeState?: string;
  agentTurnStarted?: boolean;
  providerDeliveryClaimed?: boolean;
  finalResultForSource?: boolean;
  outboxMessageState?: string;
  outboxDeliveryState?: string;
  outboxActiveMessageState?: string | null;
  promptOpenSource?: string;
  latestSemanticType?: string;
  providerLifecycleSource?: string;
  providerLifecycleState?: string;
  providerLifecycleActive?: boolean;
  providerLifecycleTerminal?: boolean;
  relatedPollingAllowed: boolean;
  canonicalLifecycleKnown: boolean;
  optimisticClientRequestId?: string;
  pendingControlRequestCount?: number;
};

export type OysterunHost2CancelControlState = {
  status: 'ready' | 'canceling' | 'accepted' | 'too_late' | 'error' | 'hidden';
  proof: OysterunHost2IntakeProof;
  error?: string;
};

// P348 R4 / Q2 (Claude Sessions only; the field is absent for other providers).
export function selectClaudeBackgroundWork(
  rawLifecycle: OysterunMessageLifecycleRawStatus
): OysterunClaudeBackgroundWork | undefined {
  return rawLifecycle.snapshot?.claude_background_work;
}

// Only background work left: the panel says "Claude is working…" with Stop all; the composer is not a Stop key.
export function selectClaudeWorkingOnly(rawLifecycle: OysterunMessageLifecycleRawStatus): boolean {
  const work = selectClaudeBackgroundWork(rawLifecycle);
  return Boolean(work && !work.replying && work.tasks.some((task) => task.status === 'running'));
}

// Claude is replying, also in a turn it started by itself.
export function selectClaudeReplying(rawLifecycle: OysterunMessageLifecycleRawStatus): boolean {
  return selectClaudeBackgroundWork(rawLifecycle)?.replying === true;
}

export function isOysterunProviderLifecycleActive(
  lifecycle: OysterunRouteCProviderLifecycle | undefined
): boolean {
  if (!lifecycle) return false;
  if (lifecycle.active === true) return true;
  return OYSTERUN_OPEN_OUTBOX_STATES.has(lifecycle.state);
}

export function isOysterunProviderLifecycleTerminal(
  lifecycle: OysterunRouteCProviderLifecycle | undefined
): boolean {
  if (!lifecycle) return false;
  if (lifecycle.terminal === true) return true;
  return OYSTERUN_TERMINAL_OUTBOX_STATES.has(lifecycle.state);
}

export function selectIsTerminal(rawLifecycle: OysterunMessageLifecycleRawStatus): boolean {
  return isOysterunProviderLifecycleTerminal(rawLifecycle.providerLifecycle);
}

export function isOysterunOptimisticRespondingActive(
  rawLifecycle: OysterunMessageLifecycleRawStatus,
  nowMs = Date.now()
): boolean {
  const optimistic = rawLifecycle.optimistic;
  if (!optimistic || optimistic.status !== 'accepted') return false;
  if (optimistic.roomId !== rawLifecycle.roomId) return false;
  if (
    optimistic.sessionId &&
    rawLifecycle.sessionId &&
    optimistic.sessionId !== rawLifecycle.sessionId
  ) {
    return false;
  }
  if (isOysterunProviderLifecycleActive(rawLifecycle.providerLifecycle)) return false;
  if (isOysterunProviderLifecycleTerminal(rawLifecycle.providerLifecycle)) return false;
  return nowMs - optimistic.createdAt <= OYSTERUN_ROUTE_C_OPTIMISTIC_RESPONDING_TTL_MS;
}

// P408 follow-up (Owner check R1025, case 9): a Chat view that mounts again for the same room and Session (a
// switch back to a warm Session) starts from the lifecycle it last showed, so a turn that is still running shows
// "is typing" at once instead of after the next Host snapshot. The remembered lifecycle is not used when the room's
// own timeline shows it is out of date: a newer user message, or the final result for that message.
export function selectRestorableRawLifecycle(
  remembered: OysterunMessageLifecycleRawStatus | undefined,
  roomId: string,
  sessionId: string | undefined,
  semanticActivity: OysterunMessageLifecycleSemanticActivity | undefined
): OysterunMessageLifecycleRawStatus | undefined {
  if (!remembered || remembered.roomId !== roomId || remembered.sessionId !== sessionId) return undefined;
  const lifecycle = remembered.providerLifecycle;
  if (!isOysterunProviderLifecycleActive(lifecycle) || isOysterunProviderLifecycleTerminal(lifecycle)) {
    return undefined;
  }
  const source = lifecycle?.source_user_event_id;
  if (semanticActivity && source && semanticActivity.sourceUserEventId !== source) return undefined;
  if (semanticActivity?.fallbackFinalResultForSource === true) return undefined;
  return {
    roomId,
    sessionId,
    snapshot: remembered.snapshot,
    providerLifecycle: lifecycle,
    semanticActivity,
    transientFailureCount: 0,
  };
}

export function selectSemanticFallbackActive(
  rawLifecycle: OysterunMessageLifecycleRawStatus,
  nowMs = Date.now()
): boolean {
  return (
    !rawLifecycle.providerLifecycle &&
    !isOysterunOptimisticRespondingActive(rawLifecycle, nowMs) &&
    rawLifecycle.semanticActivity?.semanticActiveAfterUser === true &&
    rawLifecycle.semanticActivity.fallbackFinalResultForSource !== true
  );
}

export function selectIsResponding(
  rawLifecycle: OysterunMessageLifecycleRawStatus,
  nowMs = Date.now()
): boolean {
  if (selectClaudeWorkingOnly(rawLifecycle)) return false;
  return (
    selectClaudeReplying(rawLifecycle) ||
    isOysterunProviderLifecycleActive(rawLifecycle.providerLifecycle) ||
    isOysterunOptimisticRespondingActive(rawLifecycle, nowMs) ||
    selectSemanticFallbackActive(rawLifecycle, nowMs)
  );
}

export function selectIsCancelable(rawLifecycle: OysterunMessageLifecycleRawStatus): boolean {
  return (
    rawLifecycle.providerLifecycle?.cancelable === true &&
    !isOysterunProviderLifecycleTerminal(rawLifecycle.providerLifecycle)
  );
}

export function selectCanStop(rawLifecycle: OysterunMessageLifecycleRawStatus): boolean {
  return selectIsResponding(rawLifecycle) && !selectIsTerminal(rawLifecycle);
}

export function selectComposerPrimaryAction(
  rawLifecycle: OysterunMessageLifecycleRawStatus,
  composerText: string
): 'interrupt' | 'send' {
  return selectCanStop(rawLifecycle) && composerText.length === 0 ? 'interrupt' : 'send';
}

export function selectPollingNeeded(rawLifecycle: OysterunMessageLifecycleRawStatus): boolean {
  const work = selectClaudeBackgroundWork(rawLifecycle);
  return (
    Boolean(work && (work.replying || work.tasks.length > 0)) ||
    isOysterunProviderLifecycleActive(rawLifecycle.providerLifecycle) ||
    isOysterunOptimisticRespondingActive(rawLifecycle) ||
    Number(rawLifecycle.transientFailureCount ?? 0) > 0
  );
}

export const OYSTERUN_ROUTE_C_PROVIDER_TYPING_POLL_MS = 1000;
export const OYSTERUN_ROUTE_C_CLAUDE_IDLE_POLL_MS = 3000;

// Delay of the next snapshot read, or undefined to stop until a wake. P348 R4/Q2: Claude can start background
// work or its own turn without a new user message, so a Claude Session (the snapshot carries
// claude_background_work) keeps a slow read while idle. Other providers stop as before.
export function selectPollingDelayMs(rawLifecycle: OysterunMessageLifecycleRawStatus): number | undefined {
  if (selectPollingNeeded(rawLifecycle)) return OYSTERUN_ROUTE_C_PROVIDER_TYPING_POLL_MS;
  return selectClaudeBackgroundWork(rawLifecycle) ? OYSTERUN_ROUTE_C_CLAUDE_IDLE_POLL_MS : undefined;
}

export function selectPromptOpenSource(
  rawLifecycle: OysterunMessageLifecycleRawStatus
): string | undefined {
  if (isOysterunProviderLifecycleActive(rawLifecycle.providerLifecycle)) {
    return 'host_canonical_provider_lifecycle';
  }
  if (isOysterunOptimisticRespondingActive(rawLifecycle)) {
    return 'local_send_optimistic_until_host_lifecycle';
  }
  if (selectSemanticFallbackActive(rawLifecycle)) {
    return 'semantic_fallback_while_canonical_loading';
  }
  return undefined;
}

export function selectRespondingDisplayName(
  rawLifecycle: OysterunMessageLifecycleRawStatus
): string | undefined {
  if (selectClaudeWorkingOnly(rawLifecycle)) return undefined;
  if (selectClaudeReplying(rawLifecycle)) {
    return rawLifecycle.providerLifecycle?.display_name || 'Claude';
  }
  if (isOysterunProviderLifecycleActive(rawLifecycle.providerLifecycle)) {
    return rawLifecycle.providerLifecycle?.display_name || 'Agent';
  }
  if (isOysterunOptimisticRespondingActive(rawLifecycle) || selectSemanticFallbackActive(rawLifecycle)) {
    return rawLifecycle.semanticActivity?.displayName ?? 'Agent';
  }
  return undefined;
}

export function selectOysterunRouteCRespondingState(
  rawLifecycle: OysterunMessageLifecycleRawStatus
): OysterunRouteCRespondingState {
  const providerLifecycle = rawLifecycle.providerLifecycle;
  const canonicalTerminal = isOysterunProviderLifecycleTerminal(providerLifecycle);
  const optimisticActive = isOysterunOptimisticRespondingActive(rawLifecycle);
  const displayName = selectRespondingDisplayName(rawLifecycle);
  return {
    rawLifecycle,
    agentResponding: Boolean(displayName),
    displayName,
    retrySuffix: providerLifecycle?.active && !canonicalTerminal ? providerLifecycle.retry_suffix ?? undefined : undefined,
    sourceUserEventId:
      providerLifecycle?.source_user_event_id ?? rawLifecycle.semanticActivity?.sourceUserEventId,
    host2IntakeState: providerLifecycle?.host2_intake_state ?? undefined,
    agentTurnStarted: providerLifecycle?.agent_turn_started,
    providerDeliveryClaimed: providerLifecycle?.provider_delivery_claimed,
    finalResultForSource: providerLifecycle ? canonicalTerminal : undefined,
    outboxMessageState: providerLifecycle?.active_message_state ?? undefined,
    outboxDeliveryState: providerLifecycle?.delivery_state ?? undefined,
    outboxActiveMessageState: rawLifecycle.snapshot?.delivery?.active_message_state,
    promptOpenSource: selectPromptOpenSource(rawLifecycle),
    latestSemanticType: rawLifecycle.semanticActivity?.latestSemanticType,
    providerLifecycleSource: providerLifecycle?.source,
    providerLifecycleState: providerLifecycle?.state,
    providerLifecycleActive: providerLifecycle?.active,
    providerLifecycleTerminal: providerLifecycle?.terminal,
    relatedPollingAllowed: providerLifecycle ? providerLifecycle.related_polling_allowed : true,
    canonicalLifecycleKnown: Boolean(providerLifecycle),
    optimisticClientRequestId: optimisticActive ? rawLifecycle.optimistic?.clientRequestId : undefined,
    pendingControlRequestCount: providerLifecycle?.pending_control_request_count,
  };
}

// P642 (Owner 2026-11-22): every user message the Host queues for the provider can get Cancel, not only plain text.
// Same message types as host-service/matrix-facade.mjs describeRouteCSendProviderDelivery: text, or attached files.
const OYSTERUN_HOST2_CANCEL_MEDIA_MSGTYPES = new Set([
  'm.image',
  'm.file',
  'm.video',
  'm.audio',
  'org.oysterun.multi_media',
]);

export function isOysterunHost2CancelCandidateContent(
  content: Record<string, unknown> | undefined
): boolean {
  if (!content || content['org.oysterun.semantic.v1']) return false;
  if (content.msgtype === 'm.text') {
    return typeof content.body === 'string' && content.body.trim().length > 0;
  }
  return typeof content.msgtype === 'string' && OYSTERUN_HOST2_CANCEL_MEDIA_MSGTYPES.has(content.msgtype);
}

// P660 (Owner 2026-11-23): the one rule for "a message the user sent to the Agent" — text or attached files. Cancel,
// Go To Prompt, the delivery tick and the responding state all use it, so none of them assumes a prompt is plain text.
export const isOysterunUserPromptContent = isOysterunHost2CancelCandidateContent;

// P589 (Owner 2026-11-17): Cancel shows only while the message is still in the Host queue; once the Host has
// handed it to the provider it disappears (Stop ends an answer).
export function isOysterunHost2CancelableProof(
  proof: OysterunHost2IntakeProof,
  eventId: string
): boolean {
  return (
    proof.host2_receipt_target_event_id === eventId &&
    proof.matrix_server_event_id === eventId &&
    proof.host2_intake_state === 'host2_queued' &&
    proof.cancelable === true &&
    proof.agent_turn_started === false &&
    proof.provider_delivery_claimed !== true
  );
}

export function isOysterunHost2CancelPollingTerminalProof(
  proof: OysterunHost2IntakeProof,
  eventId: string
): boolean {
  return (
    proof.host2_receipt_target_event_id === eventId &&
    proof.matrix_server_event_id === eventId &&
    (proof.agent_turn_started === true ||
      proof.provider_delivery_claimed === true ||
      proof.provider_delivery_attempted === true ||
      proof.cancelable !== true ||
      proof.host2_intake_state !== 'host2_queued')
  );
}

/** One read of a message's intake proof; `answered: false` when the Host gave no answer in time. */
export type OysterunHost2CancelProofRead =
  | { eventId: string; answered: true; proof: OysterunHost2IntakeProof }
  | { eventId: string; answered: false };

/**
 * P511 (docs/_CLIENT_STATE_SYNC.md): the per-message Cancel follows the newest
 * proof only. An entry stays only while its message is still a candidate (a
 * click in progress always stays); a proof that is no longer queued hides it,
 * whatever the page showed before, except the "Canceled" result of the user's
 * own accepted cancel. A read without an answer changes nothing.
 */
export function reconcileOysterunHost2CancelControls(
  current: Record<string, OysterunHost2CancelControlState>,
  candidateEventIds: readonly string[],
  reads: readonly OysterunHost2CancelProofRead[],
  onReady?: (eventId: string, proof: OysterunHost2IntakeProof) => void
): Record<string, OysterunHost2CancelControlState> {
  const candidates = new Set(candidateEventIds);
  const next: Record<string, OysterunHost2CancelControlState> = {};
  Object.entries(current).forEach(([eventId, state]) => {
    if (candidates.has(eventId) || state.status === 'canceling') next[eventId] = state;
  });
  reads.forEach((read) => {
    if (!read.answered || !candidates.has(read.eventId)) return;
    const { eventId, proof } = read;
    const state = current[eventId];
    if (state?.status === 'canceling') return;
    if (isOysterunHost2CancelableProof(proof, eventId)) {
      if (state?.status === 'accepted') return;
      if (state?.status !== 'ready') onReady?.(eventId, proof);
      next[eventId] = { status: 'ready', proof };
      return;
    }
    if (state?.status === 'accepted' && proof.cancel_outcome === 'accepted') {
      next[eventId] = { ...state, proof };
      return;
    }
    next[eventId] = { status: 'hidden', proof };
  });
  return next;
}

export function isOysterunCancelControlRenderStatus(
  status: OysterunHost2CancelControlState['status']
): status is 'ready' | 'canceling' | 'accepted' | 'error' {
  return (
    status === 'ready' || status === 'canceling' || status === 'accepted' || status === 'error'
  );
}

/**
 * P642 (Owner 2026-11-23 decision A): a canceled queued message keeps "Canceled" after its turn ends, a reload or
 * re-entering the Session. The Host writes a durable cancel outcome into the room timeline
 * (host-service/routec-host2-intake-state.mjs buildCancelOutcomeSemantic); an accepted one marks its target message
 * canceled, independent of the intake polling that stops when the turn ends.
 */
export function collectOysterunAcceptedCancelControls(
  payloads: (Record<string, unknown> | undefined)[]
): Record<string, OysterunHost2CancelControlState> {
  const controls: Record<string, OysterunHost2CancelControlState> = {};
  payloads.forEach((payload) => {
    if (
      !payload ||
      payload.semantic_type !== 'control.outcome' ||
      payload.control_kind !== 'cancel' ||
      payload.cancel_outcome !== 'accepted'
    ) {
      return;
    }
    const targetEventId = payload.target_user_event_id;
    const hostSessionId = payload.host_session_id;
    const matrixRoomId = payload.matrix_room_id;
    if (
      typeof targetEventId !== 'string' ||
      !targetEventId ||
      typeof hostSessionId !== 'string' ||
      typeof matrixRoomId !== 'string'
    ) {
      return;
    }
    const hash = payload.target_user_event_id_hash;
    const hashKind = payload.target_user_event_id_hash_kind;
    controls[targetEventId] = {
      status: 'accepted',
      proof: {
        marker: 'oysterun_timeline_cancel_outcome',
        host_session_id: hostSessionId,
        matrix_room_id: matrixRoomId,
        matrix_server_event_id: targetEventId,
        host2_receipt_target_event_id: targetEventId,
        host2_receipt_exact_user_event: true,
        host2_intake_state: 'canceled',
        host2_intake_state_reason: null,
        agent_turn_started: false,
        cancelable: false,
        cancel_outcome: 'accepted',
        provider_delivery_claimed: false,
        provider_delivery_attempted: false,
        provider_delivery_permitted: false,
        provider_delivery_blocked_reason: null,
        next_user_message_delivered_to_active_provider_session: false,
        source_user_event_id: targetEventId,
        source_user_event_id_raw_hash: typeof hash === 'string' ? hash : null,
        source_user_event_id_raw_hash_kind: typeof hashKind === 'string' ? hashKind : null,
        control_request_id:
          typeof payload.control_request_id === 'string' ? payload.control_request_id : null,
        control_outcome: 'accepted',
      },
    };
  });
  return controls;
}

/**
 * P589 (Owner 2026-11-17 Q2): the outcome of the user's Cancel click. Accepted shows the existing "Canceled". When the
 * Host answers too late (HTTP 409 with a too_late_to_cancel proof: the message was already handed to the provider, or
 * its turn started), the button just disappears and the answer arrives as usual. Any other failure keeps "Cancel failed".
 */
export function isOysterunCancelExplicitlyUncancelable(error: unknown): boolean {
  const failure = error as {
    message?: unknown;
    data?: {
      error?: unknown;
      cancel_outcome?: unknown;
      proof?: { cancel_outcome?: unknown };
    };
  } | null;
  const outcome = String(
    failure?.data?.cancel_outcome ?? failure?.data?.proof?.cancel_outcome ?? ''
  ).trim();
  if (
    outcome === 'not_found' ||
    outcome === 'matrix_event_not_stable_for_cancel' ||
    outcome === 'host2_intake_not_cancelable'
  ) {
    return true;
  }
  const rawText = String(failure?.data?.error ?? failure?.message ?? '').trim();
  return /^Route C Host2 intake (?:record|proof) not found/i.test(rawText);
}

export function resolveOysterunHost2CancelClick(
  outcome: { proof: OysterunHost2IntakeProof } | { error: unknown }
):
  | { status: 'accepted' | 'too_late'; proof: OysterunHost2IntakeProof }
  | { status: 'error'; message: string } {
  if ('proof' in outcome) {
    return {
      status: outcome.proof.cancel_outcome === 'accepted' ? 'accepted' : 'too_late',
      proof: outcome.proof,
    };
  }
  const { error } = outcome;
  const failure = error as { status?: unknown; data?: { proof?: OysterunHost2IntakeProof } } | null;
  const proof = failure?.data?.proof;
  if (failure?.status === 409 && proof && proof.cancel_outcome === 'too_late_to_cancel') {
    return { status: 'too_late', proof };
  }
  return { status: 'error', message: error instanceof Error ? error.message : String(error) };
}
