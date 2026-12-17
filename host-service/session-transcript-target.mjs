import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export class SessionTranscriptError extends Error {
  constructor(status, reason, message) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

// Only transcript GET consumers use this boundary. Shared live mutation and
// runtime grant verification (including live-grant refresh/expiry) stay owned
// by the Host. Verify the live actor before reading retained target metadata.
export function resolveSessionTranscriptTarget({
  sessionId, sessionRef, requestedAgentId, runtimeOnly,
  verifyRuntimeActor, verifyLiveTarget, resolveLiveRef, getLive, getHistory,
  authorizeAgent,
}) {
  const actorAuth = runtimeOnly ? verifyRuntimeActor() : null;
  if (runtimeOnly && !actorAuth) return null;
  let resolution = null;
  let id = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!id) {
    const ref = typeof sessionRef === "string" ? sessionRef.trim() : "";
    if (!ref) throw new SessionTranscriptError(400, "session_target_required", "session_id or live session_ref required");
    const resolved = resolveLiveRef(ref);
    if (!resolved) return null;
    id = resolved.sessionId;
    resolution = resolved.resolution;
  }
  const live = getLive(id);
  const record = live ? null : getHistory().find((row) => row.session_id === id);
  if (!live && !record) {
    throw new SessionTranscriptError(404, "session_history_row_not_found", "Session not found in live or retained history; stopped targets require exact --session-id");
  }
  const agentId = live?.agentId || record?.agent_id;
  if (typeof agentId !== "string" || !agentId.trim()) {
    throw new SessionTranscriptError(503, "session_history_owner_invalid", "Retained transcript ownership metadata is unavailable");
  }
  let runtimeAuth = actorAuth;
  if (runtimeOnly) {
    if (live) {
      runtimeAuth = verifyLiveTarget(id, agentId);
      if (!runtimeAuth) return null;
    } else if (actorAuth.grant.grant_kind !== "live_session") {
      // P309: any verified live Session reads any retained stopped Session,
      // whatever its Agent (the P307 live rule); no Agent comparison here.
      throw new SessionTranscriptError(403, "history_runtime_actor_not_live", "History transcript requires a verified live Session actor");
    }
  } else if (!authorizeAgent(agentId)) return null;
  if (requestedAgentId && requestedAgentId !== agentId) {
    throw new SessionTranscriptError(403, "target_session_agent_mismatch", "Transcript target does not match explicit agent assertion");
  }
  return {
    sessionId: id, agentId, resolution, runtimeAuth,
    target_state: live ? "live" : "stopped",
    target_source: live ? "live_session" : "session_history",
  };
}

export function sessionTranscriptTargetFields(target) {
  return { target_state: target.target_state, target_source: target.target_source };
}

// Process-owned signing key: restart invalidates prior page cursors, just as
// the existing search cursor. No durable credential or target data writes.
export function createHistoryTranscriptPager({ secret = randomBytes(32), now = Date.now } = {}) {
  const sign = (payload) => createHmac("sha256", secret).update(payload).digest("base64url");
  const identity = (binding, limit) => ({ session_id: binding.host_session_id, agent_id: binding.host_agent_id, room_id: binding.matrix_room_id, limit, direction: "forward", query: "messages" });
  const invalid = () => new SessionTranscriptError(400, "history_messages_cursor_invalid", "History next_batch is invalid, expired or incompatible with target/page size");
  return {
    read({ binding, rawLimit, cursor, afterSeqPresent, readAfter }) {
      if (afterSeqPresent) throw new SessionTranscriptError(400, "history_messages_numeric_cursor_forbidden", "History messages use opaque next_batch, not after_seq");
      const limit = rawLimit === null || rawLimit === undefined || rawLimit === "" ? 20 : Number(rawLimit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new SessionTranscriptError(400, "history_messages_limit_invalid", "History limit must be an integer between 1 and 100");
      const scope = identity(binding, limit);
      let afterSeq = 0;
      if (cursor) {
        if (typeof cursor !== "string" || cursor.length > 4096) throw invalid();
        const [version, payload, signature, extra] = cursor.split(".");
        if (version !== "p282_v1" || !payload || !signature || extra !== undefined) throw invalid();
        const expected = Buffer.from(sign(payload)); const supplied = Buffer.from(signature);
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) throw invalid();
        let decoded;
        try { decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { throw invalid(); }
        if (Object.entries(scope).some(([key, value]) => decoded[key] !== value) || !Number.isSafeInteger(decoded.after_seq) || decoded.after_seq < 0 || !Number.isSafeInteger(decoded.expires_at) || decoded.expires_at <= now()) throw invalid();
        afterSeq = decoded.after_seq;
      }
      const result = readAfter({ binding, limit, afterSeq });
      let nextBatch = null;
      if (result.sync.has_more) {
        const nextSeq = result.read_checkpoint_after_seq ?? result.sync.next_after_seq;
        if (!Number.isSafeInteger(nextSeq) || nextSeq <= afterSeq) throw new SessionTranscriptError(503, "history_messages_cursor_no_progress", "History page cannot advance safely");
        const payload = Buffer.from(JSON.stringify({ ...scope, after_seq: nextSeq, expires_at: now() + 15 * 60 * 1000 })).toString("base64url");
        nextBatch = `p282_v1.${payload}.${sign(payload)}`;
      }
      return { ...result, next_batch: nextBatch, page: { limit, returned: result.messages.length, has_more: Boolean(nextBatch), next_batch: nextBatch }, pagination_contract: "opaque_next_batch_v1" };
    },
  };
}
