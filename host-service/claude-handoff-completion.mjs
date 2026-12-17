// Completion ordering is local: never await the delivery network round trips.
// SessionManager owns the 5-second ceiling for this entire operation.
export async function completeClaudeHandOff({ writes, handoff, telegram, sessionId }) {
  await Promise.all(writes);
  await Promise.all(handoff.effects);
  const state = telegram.listeners.get(sessionId);
  if (!state) return;
  const throughSeq = handoff.throughSeq ??
    (await telegram.readLatestCommittedSeq({ binding: state.binding })).latest_committed_seq;
  void telegram.flushOutboundTranscript(sessionId, {
    waitForIdle: true, throughSeq,
  }).catch(error => console.warn(`[p388] Telegram hand-off flush failed: ${error.message || error}`));
}
