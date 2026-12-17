export function buildProviderAuthRequiredChatEvent(session, requestId = null) {
  const auth = session?.providerAuthRequired;
  if (!session?.id || !auth?.message) return null;
  const requestSuffix = typeof requestId === "string" && requestId.trim()
    ? `_${requestId.trim().replace(/[^A-Za-z0-9_-]/gu, "_")}`
    : "";
  const controlRequestId = `provider_auth_required_${session.id}${requestSuffix}`;
  return {
    type: "control.outcome",
    provider: session.provider || session.adapterId || null,
    semantic_body: auth.message,
    control_kind: "provider_authentication",
    control_family: "provider_request",
    control_origin: "host",
    control_request_id: controlRequestId,
    control_outcome_id: `${controlRequestId}_outcome`,
    control_outcome: "login_required",
    outcome: "login_required",
    actor: "host",
    target_id: session.id,
    target_session_id: session.id,
    failure_classification: auth.failureClassification,
    error_origin: auth.errorOrigin,
    error_scope: auth.errorScope,
    source_id: "oysterun-host",
    source_label: "p424_provider_auth_required_chat_message",
    durable: true,
    replay_policy: "latest_state_only",
    provider_delivery_attempted: false,
  };
}

export function isClaimedProviderAuthFailureCompletion({
  providerId,
  event,
  providerTurnId,
}) {
  return Boolean(
    providerTurnId &&
      providerId === "claude" &&
      event?.type === "session.lifecycle" &&
      event?.lifecycle === "failed" &&
      event?.failure_classification ===
        "provider_session_authentication_failed" &&
      event?.provider_completion_status === "failed"
  );
}

export function shouldCommitProviderAuthRequiredChatMessage(outboxMessage) {
  return !(
    outboxMessage?.state === "failed" &&
    outboxMessage?.providerTerminalFailureClassification ===
      "provider_session_authentication_failed"
  );
}

export async function commitProviderAuthRequiredChatMessage({
  session,
  requestId = null,
  writeHostControlSemanticEvent,
}) {
  const event = buildProviderAuthRequiredChatEvent(session, requestId);
  if (!event) return null;
  if (typeof writeHostControlSemanticEvent !== "function") {
    throw new Error("Provider login message writer is unavailable");
  }
  const result = await writeHostControlSemanticEvent({ session, event });
  if (result?.semantic_matrix_event_committed !== true) {
    throw new Error(
      `Provider login message was not committed to Chat (${result?.status || "unknown"})`
    );
  }
  return result;
}
