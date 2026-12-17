export const LEGACY_SESSION_ALIAS_NOTICES = Object.freeze({
  missing_agent_profile_context:
    "Requested session profile is missing a session id. Opening Sessions.",
  missing_session_loop_context:
    "Requested Loop page is missing a session id. Opening Sessions.",
});

const LEGACY_SESSION_ALIAS_SURFACES = Object.freeze({
  "/app/agent-profile": {
    surface: "profile",
    notice: "missing_agent_profile_context",
  },
  "/app/session-loop": {
    surface: "loop",
    notice: "missing_session_loop_context",
  },
});

export function buildLegacySessionAliasTarget(pathname, search = "") {
  const alias = LEGACY_SESSION_ALIAS_SURFACES[String(pathname || "")];
  if (!alias) return null;
  const query = new URLSearchParams(String(search || ""));
  const sessionId = String(query.get("session_id") || "").trim();
  if (!sessionId) {
    return `/app/sessions?notice=${encodeURIComponent(alias.notice)}`;
  }
  return `/app/sessions/${encodeURIComponent(sessionId)}/${alias.surface}${
    query.size ? `?${query.toString()}` : ""
  }`;
}

export function getLegacySessionAliasNotice(notice) {
  return LEGACY_SESSION_ALIAS_NOTICES[String(notice || "")] || "";
}
