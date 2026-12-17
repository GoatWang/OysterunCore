// P587 (approved design: mail sent by a Session shows that Session's AI): a mail sent with a live Session's runtime
// capability records that Session and its agent from the verified credential, never from the request body. A body
// value naming another Session or agent is refused with the same error as other capability-bound Mail fields.

const text = (value) => (typeof value === "string" ? value.trim() : "");

function scopeMismatch(fieldName) {
  const err = new Error(`${fieldName} does not match capability grant`);
  err.code = "mail_capability_scope_mismatch";
  return err;
}

export function applyLiveSessionMailSender(createInput, body, actorSession) {
  const sessionId = text(actorSession?.id);
  const agentId = text(actorSession?.agentId);
  if (!sessionId) throw new Error("live Session mail sender is unknown");
  const bodySessionId = text(body?.session_id) || text(body?.sessionId);
  const bodyAgentId = text(body?.agent_id) || text(body?.agentId);
  if (bodySessionId && bodySessionId !== sessionId) throw scopeMismatch("session_id");
  if (bodyAgentId && agentId && bodyAgentId !== agentId) throw scopeMismatch("agent_id");
  return { ...createInput, sessionId, agentId: agentId || createInput.agentId };
}
