import {
  POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS,
  sidebarLiveSessionOrder,
} from "./post-stop-navigation.mjs";

// P421 (Owner 2026-11-11 Q2 "A", Q3 "A"): opening /app, /app/sessions or
// signing in shows the last Chat viewed in this browser while that Session is
// still running, else the first running Session in sidebar order, else the
// "No sessions yet" screen. A running Session in a collapsed tag group counts,
// as for P400 (Owner 2026-11-01 Q3 A).
const normalizedId = (value) => (typeof value === "string" ? value.trim() : "");

export function resolveEntryDestination({
  rows,
  lastChatSessionId,
  tagExpansionState,
  includeCollapsedGroups = POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS,
}) {
  const running = sidebarLiveSessionOrder(rows, { tagExpansionState, includeCollapsedGroups });
  const last = normalizedId(lastChatSessionId);
  const lastRow = last && running.find((row) => normalizedId(row.session_id) === last);
  const target = lastRow || running.find((row) => normalizedId(row.session_id));
  return target
    ? { kind: "session", sessionId: normalizedId(target.session_id) }
    : { kind: "no_session" };
}
