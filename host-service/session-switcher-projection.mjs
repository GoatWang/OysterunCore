import { projectSessionTags, sessionTagIdentity } from "./session-tags.mjs";

export function buildSessionSwitcherRows({
  liveSessions,
  previewBySessionId = new Map(),
  bindingBySessionId = new Map(),
  metadataOnly = false,
  tagLabels = new Map(),
}) {
  const runningRows = liveSessions
    .map((session) => {
      const sessionId = session.id || session.sessionId;
      const preview = previewBySessionId.get(sessionId) || {};
      const binding = bindingBySessionId.get(sessionId) || null;
      const tagsProjection = projectSessionTags(session);
      return {
        kind: "running",
        session_id: sessionId,
        agent_id: session.agentId || session.agent_id,
        session_name: session.sessionName || session.session_name || sessionId,
        ...tagsProjection,
        session_tag_labels_error: tagLabels.storeError || null,
        primary_tag_label: tagLabels.get(sessionTagIdentity(tagsProjection.tags[0] || "")) || null,
        agent_folder: session.cwd || session.agent_folder || null,
        runtime: session.provider || session.runtime || null,
        model: session.model || null,
        reasoning_effort:
          session.reasoningEffort || session.reasoning_effort || null,
        permission_mode:
          session.permissionMode || session.permission_mode || null,
        approval_policy:
          session.approvalPolicy || session.approval_policy || null,
        started_at: session.startedAt || session.started_at || null,
        last_active_at: session.lastActiveAt || session.last_active_at || null,
        ...(metadataOnly ? {} : { matrix_room_id: binding?.matrix_room_id || null }),
        running: true,
        resume_supported: false,
        resume_unavailable_reason: null,
        ...preview,
      };
    })
    .sort((left, right) => {
      const leftTime = Date.parse(left.last_active_at || left.started_at || 0);
      const rightTime = Date.parse(
        right.last_active_at || right.started_at || 0
      );
      return (rightTime || 0) - (leftTime || 0);
    });
  return runningRows;
}
