// Only explicit provider retry signals enter this ephemeral typing projection.
// No provider prose, quota snapshots, or HTTP status alone imply a retry.
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null;
export function providerRetrySignal(provider, payload) {
  if (provider === 'codex') {
    if (typeof payload?.willRetry !== 'boolean') return null;
    return { waiting: payload.willRetry, rate_limited: payload.error?.codexErrorInfo === 'rateLimitExceeded' };
  }
  if (provider === 'claude') {
    if (payload?.type !== 'system' || payload.subtype !== 'api_retry') return null;
    return { waiting: true, rate_limited: payload.error_status === 429 || payload.error === 'rate_limit',
      attempt: positive(payload.attempt), max_attempts: positive(payload.max_retries),
      delay_ms: Number.isFinite(payload.retry_delay_ms) && payload.retry_delay_ms >= 0 ? payload.retry_delay_ms : null };
  }
  if (provider === 'xai') {
    if (payload?.sessionUpdate !== 'retry_state' || !['retrying', 'exhausted', 'failed'].includes(payload.type)) return null;
    return { waiting: payload.type === 'retrying', rate_limited: payload.error_type === 'rate_limited',
      attempt: positive(payload.attempt), max_attempts: positive(payload.max_retries) };
  }
  return null;
}
export function providerRetrySuffix(signal) {
  if (!signal?.waiting) return null;
  let text = signal.rate_limited ? ' is waiting to retry: rate limited…' : ' is waiting to retry…';
  if (signal.attempt) text += signal.max_attempts ? ` (attempt ${signal.attempt}/${signal.max_attempts})` : ` (attempt ${signal.attempt})`;
  if (signal.delay_ms != null) text += ` (retry delay ${signal.delay_ms / 1000}s)`;
  return text;
}
export function updateProviderRetryState(session, event, activeMessage) {
  if (event.provider_thread_scope === 'child' || event.claude_subagent_session || event.claude_initiated) return false;
  if (event.type === 'provider.retry') {
    if (!activeMessage || !['running', 'dispatching'].includes(activeMessage.state)) return false;
    const suffix = providerRetrySuffix(event.retry);
    session._providerRetry = suffix ? { message_id: activeMessage.id, suffix } : null;
    return true;
  }
  const output = (['message.assistant.delta', 'message.assistant', 'message.thinking'].includes(event.type) && typeof event.text === 'string' && event.text.length > 0) ||
    ['tool.call', 'tool.result', 'tool.update'].includes(event.type);
  const terminal = ['turn.completed', 'runtime.error', 'session.exit'].includes(event.type) ||
    (event.type === 'session.notice' && ['turn.started', 'interrupt.requested'].includes(event.subtype));
  if (session._providerRetry && (output || terminal)) { session._providerRetry = null; return true; }
  return false;
}
