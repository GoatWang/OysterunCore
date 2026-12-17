export function deriveSessionSwitcherViewportBounds({
  viewport,
  innerHeight,
  headerHeight = 56,
  bottomObstructionHeight = 0,
}) {
  const visibleTop = Number.isFinite(viewport?.offsetTop)
    ? Math.max(0, viewport.offsetTop)
    : 0;
  const visibleHeight = Number.isFinite(viewport?.height)
    ? Math.max(0, viewport.height)
    : Math.max(0, Number(innerHeight) || 0);
  const top = Math.max(headerHeight, visibleTop);
  return {
    top,
    height: Math.max(0, visibleTop + visibleHeight - top),
    bottomInset: Math.max(0, Number(bottomObstructionHeight) || 0),
  };
}

export function hasOtherUnreadSession({ previews, currentSessionId }) {
  return (Array.isArray(previews) ? previews : []).some(
    (preview) =>
      preview?.session_id !== currentSessionId &&
      preview?.has_unread_completed_message === true
  );
}

export function assertSessionSwitcherProjection(value) {
  const rows = Array.isArray(value?.session_rows) ? value.session_rows : [];
  const rowIds = rows.map((row) => row?.session_id);
  const nullableString = (entry) => typeof entry === "string" || entry === null;
  const validRows = rows.every(
    (row) =>
      row &&
      row.kind === "running" &&
      typeof row.session_id === "string" &&
      row.session_id.trim() === row.session_id &&
      row.session_id.length > 0 &&
      typeof row.agent_id === "string" &&
      row.agent_id.trim() === row.agent_id &&
      row.agent_id.length > 0 &&
      typeof row.session_name === "string" &&
      row.session_name.trim().length > 0 &&
      nullableString(row.agent_folder) &&
      nullableString(row.runtime) &&
      nullableString(row.model) &&
      nullableString(row.started_at) &&
      nullableString(row.last_active_at) &&
      nullableString(row.matrix_room_id) &&
      nullableString(row.resume_unavailable_reason) &&
      typeof row.running === "boolean" &&
      row.running === true &&
      typeof row.resume_supported === "boolean" &&
      row.resume_supported === false
  );
  if (
    value?.status !== "session_list_previews" ||
    value.session_switcher_projection_contract !==
      "routec.p217_live_session_switcher_projection.v1" ||
    value.session_switcher_projection_batched !== true ||
    value.session_switcher_per_row_http_requests !== 0 ||
    value.session_switcher_matrix_query_count !== 0 ||
    !Number.isSafeInteger(value.session_count) ||
    value.session_count !== rows.length ||
    new Set(rowIds).size !== rows.length ||
    !validRows
  ) {
    throw new Error("Session switcher projection is unavailable.");
  }
  return value;
}
