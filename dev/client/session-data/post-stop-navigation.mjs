import {
  groupRunningSessionsByPrimaryTag,
  isSessionTagGroupExpanded,
} from "./session-tag-groups.mjs";

// P400: where the page goes after a Session is stopped from this page. The
// Chat menu, the sidebar row menu (P429) and the command palette (P399) all
// use this.
//
// Owner 2026-11-01 (round-start question report 20261101_0):
// - Q3 A: a live Session inside a collapsed tag group still counts for "the
//   top of the sidebar".
// - Q10(a) A: a Session stopped elsewhere (another tab, the CLI, an agent) is
//   not a stop made here: its page does not jump.
// - Q10(b), Owner-modified A: stopping the Session while on one of its
//   sub-pages (Profile, Loop, Explorer, file preview, Message Search) returns
//   to that Session's Chat; only a stop on its Chat page jumps.
export const POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS = true;

const normalizedId = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * Running Sessions in the order the sidebar lists them: untagged rows first,
 * then each tag group in turn. `rows` is the Session data order.
 */
export function sidebarLiveSessionOrder(
  rows,
  {
    tagExpansionState = {},
    includeCollapsedGroups = POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS,
  } = {}
) {
  if (!Array.isArray(rows)) throw new TypeError("Session rows are required");
  const running = rows.filter((row) => row?.kind === "running");
  const { untagged, groups } = groupRunningSessionsByPrimaryTag(running);
  const ordered = [...untagged];
  for (const group of groups) {
    if (includeCollapsedGroups || isSessionTagGroupExpanded(tagExpansionState, group.identity)) {
      ordered.push(...group.rows);
    }
  }
  return ordered;
}

/**
 * The page's relation to the stopped Session: its Chat page (`chat`), one of
 * its sub-pages (`subpage`), or any other page (`other`, Owner Q2 A: the
 * page stays). `pageSessionId`/`pageSurface` come from a
 * `/app/sessions/<id>/<surface>` path; the Chat client's own pages (Message
 * Search) have none and belong to the committed Chat Session.
 */
export function classifyPostStopPage({
  stoppedSessionId,
  currentSessionId,
  pageSessionId,
  pageSurface,
  chatClientPage,
}) {
  const stopped = normalizedId(stoppedSessionId);
  if (!stopped) return "other";
  const pageSession = normalizedId(pageSessionId);
  if (pageSession) {
    if (pageSession !== stopped) return "other";
    return pageSurface === "chat" ? "chat" : "subpage";
  }
  return chatClientPage === true && normalizedId(currentSessionId) === stopped
    ? "subpage"
    : "other";
}

/**
 * The destination after `stoppedSessionId` stopped from its Chat page: the
 * first other live Session in sidebar order, or, when there is none, the
 * "No sessions yet" screen (P421, Owner 2026-11-11: the only P400 change).
 */
export function resolvePostStopDestination({
  rows,
  stoppedSessionId,
  tagExpansionState,
  includeCollapsedGroups = POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS,
}) {
  const stopped = normalizedId(stoppedSessionId);
  if (!stopped) throw new TypeError("The stopped Session id is required");
  const next = sidebarLiveSessionOrder(rows, { tagExpansionState, includeCollapsedGroups }).find(
    (row) => normalizedId(row.session_id) && normalizedId(row.session_id) !== stopped
  );
  return next
    ? { kind: "session", sessionId: normalizedId(next.session_id) }
    : { kind: "no_session" };
}
