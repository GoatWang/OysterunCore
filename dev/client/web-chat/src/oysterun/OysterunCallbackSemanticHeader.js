const CALLBACK_STATES = new Set([
  'waiting_target',
  'result_ready',
  'source_queued',
  'delivered',
  'cancelled',
  'dropped_source_stopped',
  'failed',
]);
const TARGET_OUTCOMES = new Set([
  'completed',
  'failed',
  'interrupted',
  'cancelled',
  'completed_without_message',
  'delivery_failed_before_start',
]);

const stringField = (payload, name) => {
  const value = payload?.[name];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
};

const hostAttributedMessage = (payload) =>
  stringField(payload, 'semantic_type') === 'message.user' &&
  stringField(payload, 'matrix_event_sender_actor_key') === 'host' &&
  stringField(payload, 'matrix_event_sender_actor_kind') === 'host' &&
  payload?.matrix_sender_semantic_role_distinct === true;

export function projectOysterunSchedulerVisibleAttribution(content) {
  const payload = content?.['org.oysterun.semantic.v1'];
  if (!hostAttributedMessage(payload)) return null;
  if (stringField(payload, 'delivery_kind') !== 'scheduler_run') return null;
  if (
    !stringField(payload, 'schedule_id') ||
    !stringField(payload, 'schedule_run_id') ||
    !stringField(payload, 'agent_id') ||
    !stringField(payload, 'target_session_id') ||
    payload.callback_requested !== false ||
    payload.callback_lifecycle_created !== false
  ) return null;
  const attribution = stringField(payload, 'visible_attribution');
  if (!/^Scheduled Agent · \S(?:.*\S)?$/.test(attribution)) return null;
  return attribution;
}

export function projectOysterunCallbackSemanticHeader(payload) {
  if (!hostAttributedMessage(payload)) return null;
  const deliveryKind = stringField(payload, 'delivery_kind');
  const sourceSessionId = stringField(payload, 'source_session_id');
  const sourceSessionName = stringField(payload, 'source_session_name');
  const targetSessionId = stringField(payload, 'target_session_id');
  const targetSessionName = stringField(payload, 'target_session_name');
  if (!sourceSessionId || !sourceSessionName || !targetSessionId || !targetSessionName) return null;

  if (deliveryKind === 'cross_session') {
    const messageId = stringField(payload, 'host_message_id');
    if (!messageId || typeof payload.callback_requested !== 'boolean') return null;
    const callbackId = stringField(payload, 'callback_id');
    if (payload.callback_requested && !callbackId) return null;
    if (!payload.callback_requested && callbackId) return null;
    return {
      kind: 'session_message',
      title: 'Session message',
      localizedTitle: '工作階段訊息',
      sourceSessionId,
      sourceSessionName,
      targetSessionId,
      targetSessionName,
      messageId,
      callbackRequested: payload.callback_requested,
      callbackId: callbackId || null,
      stableKey: `session_message:${messageId}`,
    };
  }

  if (deliveryKind !== 'callback_result') return null;
  const callbackId = stringField(payload, 'callback_id');
  const messageId = stringField(payload, 'callback_result_message_id');
  const replyToMessageId = stringField(payload, 'reply_to_message_id');
  const originalRequestMatrixEventId = stringField(payload, 'original_request_matrix_event_id');
  const targetProviderTurnId = stringField(payload, 'target_provider_turn_id');
  const targetCompletionEventId = stringField(payload, 'target_completion_event_id');
  const targetResultEventId = stringField(payload, 'target_result_event_id');
  const targetDeliveryFailureReceiptId = stringField(payload, 'target_delivery_failure_receipt_id');
  const callbackState = stringField(payload, 'callback_state');
  const targetOutcome = stringField(payload, 'target_outcome');
  const hasTargetTerminalIdentity = Boolean(
    targetCompletionEventId || targetDeliveryFailureReceiptId,
  );
  const hasTargetTurnIdentity = Boolean(targetProviderTurnId || targetDeliveryFailureReceiptId);
  if (
    !callbackId ||
    !messageId ||
    !replyToMessageId ||
    !originalRequestMatrixEventId ||
    !hasTargetTurnIdentity ||
    !hasTargetTerminalIdentity ||
    !CALLBACK_STATES.has(callbackState) ||
    !TARGET_OUTCOMES.has(targetOutcome) ||
    (targetOutcome === 'completed' && !targetResultEventId)
  )
    return null;
  return {
    kind: 'complete_message',
    title: 'Complete message',
    localizedTitle: '完成訊息',
    sourceSessionId,
    sourceSessionName,
    targetSessionId,
    targetSessionName,
    messageId,
    callbackId,
    replyToMessageId,
    originalRequestMatrixEventId,
    targetProviderTurnId: targetProviderTurnId || null,
    targetCompletionEventId: targetCompletionEventId || null,
    targetResultEventId: targetResultEventId || null,
    targetDeliveryFailureReceiptId: targetDeliveryFailureReceiptId || null,
    callbackState,
    targetOutcome,
    stableKey: `complete_message:${callbackId}:${messageId}`,
  };
}
