import React from 'react';
import {
  markOysterunSessionUnread,
  requestOysterunSessionSurface,
  type OysterunMarkSessionUnreadResult,
  type OysterunSessionSwitcherRow,
} from './OysterunHostClient';

// P429: the Session row "…" actions of the Sessions page, shared with the
// Chat sidebar row menu (names, icons, order, no confirmation step, and the
// same Host requests). Each surface keeps only its own follow-up: the
// Sessions page refreshes its list; the sidebar applies the P400 page rules.

export type SessionRowActionId = 'duplicate' | 'restart' | 'mark_unread' | 'stop' | 'resume';
export type SessionActionIconName = 'duplicate' | 'resume' | 'unread' | 'stop';

export type SessionRowAction = {
  id: SessionRowActionId;
  label: string;
  icon: SessionActionIconName;
  danger?: boolean;
};

const DUPLICATE: SessionRowAction = {
  id: 'duplicate',
  label: 'Duplicate Setup',
  icon: 'duplicate',
};

/** The live-Session actions in Sessions page order. */
export const RUNNING_SESSION_ROW_ACTIONS: readonly SessionRowAction[] = Object.freeze([
  DUPLICATE,
  { id: 'restart', label: 'Restart', icon: 'resume' },
  { id: 'mark_unread', label: 'Mark as unread', icon: 'unread' },
  { id: 'stop', label: 'Stop', icon: 'stop', danger: true },
]);

/** The stopped-Session actions in Sessions page order. */
export const HISTORY_SESSION_ROW_ACTIONS: readonly SessionRowAction[] = Object.freeze([
  DUPLICATE,
  { id: 'resume', label: 'Resume Chat', icon: 'resume' },
]);

export const resumeUnavailableReason = (row: OysterunSessionSwitcherRow): string => {
  switch (row.resume_unavailable_reason) {
    case 'agent_folder_missing':
      return 'Saved AgentFolder no longer exists (agent_folder_missing)';
    case 'matrix_timeline_missing':
      return 'Matrix transcript unavailable';
    case 'provider_unavailable':
      return 'Provider unavailable';
    // R1028 (Owner B): a Codex Session gets its provider conversation on its first message.
    case 'provider_resume_metadata_missing':
      return 'No conversation to resume: this Session was stopped before its first message.';
    default:
      return 'Resume unavailable';
  }
};

// R1028: the "stopped before its first message" Resume reason is read in full, not cut off.
export const resumeReasonShownInFull = (reason: string | null | undefined): boolean =>
  reason === 'provider_resume_metadata_missing';

/** Why "Mark as unread" is unavailable for this row, or '' when it can run. */
export function sessionRowMarkUnreadBlocker(
  row: OysterunSessionSwitcherRow,
  { pending, unread }: { pending: boolean; unread: boolean }
): string {
  if (pending) return 'Marking as unread';
  if (unread) return 'Session is already unread';
  if (!row.latest_completed_event_id) return 'No completed reply is available to mark unread';
  if (!row.matrix_room_id) return 'Session unread status is unavailable';
  return '';
}

const SESSION_ACTION_ICON_PATHS: Record<SessionActionIconName, readonly string[]> = {
  duplicate: [
    'M8 7.5V5.8c0-1 .8-1.8 1.8-1.8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8h-1.7',
    'M5.8 8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8H5.8c-1 0-1.8-.8-1.8-1.8V9.8C4 8.8 4.8 8 5.8 8Z',
    'M9 11.5v5',
    'M6.5 14h5',
  ],
  resume: ['M12 21a9 9 0 1 0-8.2-5.3', 'M3 21v-5h5', 'M10 8.8v6.4l5-3.2-5-3.2Z'],
  unread: ['M5 12a7 7 0 1 0 2-4.9', 'M5 4.8v4.8h4.8'],
  stop: ['M12 21a9 9 0 1 0 0-18a9 9 0 0 0 0 18Z', 'M9 9h6v6H9z'],
};

export function SessionActionIcon({ name }: { name: SessionActionIconName }) {
  // The stroke attributes match the Sessions page stylesheet, so the icon
  // looks the same on pages that do not load it (the Chat sidebar).
  return (
    <span className="session-row-menu-action-icon" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        {SESSION_ACTION_ICON_PATHS[name].map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  );
}

export type SessionLifecycleActionResponse = { session_id?: string | null };

/** Duplicate Setup and Resume Chat open the full Session Setup page. */
export function openSessionSetupForRow(
  action: 'duplicate' | 'resume',
  row: OysterunSessionSwitcherRow,
  navigate: (path: string) => void,
  options: { returnPath?: string } = {}
): void {
  navigate(
    `/app/session-setup?source_session_id=${encodeURIComponent(row.session_id)}${
      action === 'resume' ? '&resume=1' : ''
    }${options.returnPath ? `&return_path=${encodeURIComponent(options.returnPath)}` : ''}`
  );
}

export function markSessionRowUnread(
  row: OysterunSessionSwitcherRow
): Promise<OysterunMarkSessionUnreadResult> {
  if (!row.matrix_room_id) throw new Error('Session unread status is unavailable');
  return markOysterunSessionUnread({
    sessionId: row.session_id,
    matrixRoomId: row.matrix_room_id,
  });
}

/** Restart and Stop: no confirmation step, as on the Sessions page. */
export function runSessionLifecycleAction(
  action: 'stop' | 'restart',
  row: OysterunSessionSwitcherRow
): Promise<SessionLifecycleActionResponse> {
  return requestOysterunSessionSurface<SessionLifecycleActionResponse>(
    action === 'stop' ? '/session/stop' : '/session/restart',
    { method: 'POST', body: JSON.stringify({ session_id: row.session_id }) }
  );
}
