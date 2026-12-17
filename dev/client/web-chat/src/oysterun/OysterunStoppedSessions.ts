import {
  getManagedHostConnectionStatus,
  subscribeManagedHostConnectionStatus,
} from '../../../connectivity/managed-host-browser.mjs';
import {
  oysterunSessionDataScope,
  requestOysterunSessionSurface,
  type OysterunSessionSwitcherRow,
} from './OysterunHostClient';

// P459: the stopped Sessions shown by the Sessions page and the Chat sidebar.

type StoppedRowPayload = OysterunSessionSwitcherRow & { created_at?: string | null };

type StoppedPreview = {
  session_id: string;
  status?: string;
  last_message_preview?: string | null;
  matrix_room_id?: string | null;
  latest_completed_event_id?: string | null;
  latest_completed_stream_seq?: number;
  read_through_stream_seq?: number;
  has_unread_completed_message?: boolean;
};

// P459: a return to Sessions draws the last rows at once. The scope is the Host and sign-in,
// so another Host or account never sees them; the rows live only in this page's memory.
let stoppedRowsCache: { scope: string; rows: OysterunSessionSwitcherRow[] } | undefined;

export function cachedOysterunStoppedSessions(): OysterunSessionSwitcherRow[] {
  return stoppedRowsCache?.scope === oysterunSessionDataScope() ? stoppedRowsCache.rows : [];
}

export function rememberOysterunStoppedSessions(rows: OysterunSessionSwitcherRow[]): void {
  stoppedRowsCache = { scope: oysterunSessionDataScope(), rows };
}

/** A re-read row keeps the preview it already shows until the new previews arrive. */
export function withOysterunStoppedRowsShownPreview(
  rows: OysterunSessionSwitcherRow[],
  shown: OysterunSessionSwitcherRow[]
): OysterunSessionSwitcherRow[] {
  const shownById = new Map(shown.map((row) => [row.session_id, row]));
  return rows.map((row) => {
    const prior = shownById.get(row.session_id);
    return prior
      ? {
          ...row,
          status: prior.status,
          last_message_preview: prior.last_message_preview,
          latest_completed_event_id: prior.latest_completed_event_id,
          latest_completed_stream_seq: prior.latest_completed_stream_seq,
          read_through_stream_seq: prior.read_through_stream_seq,
          has_unread_completed_message: prior.has_unread_completed_message,
        }
      : row;
  });
}

// P361 / P421 (Owner Q-D "B"): the Host's restore after a restart, as the
// former Sessions page read it; `selectRunningDesiredOpenSessions` picks the
// Sessions still restoring.
export async function readOysterunDesiredOpenRestore(): Promise<unknown> {
  const payload = await requestOysterunSessionSurface<{ desired_open_restore?: unknown }>(
    '/sessions?include_previews=0',
    { method: 'GET' }
  );
  return payload.desired_open_restore ?? null;
}

export async function readOysterunStoppedSessions(): Promise<OysterunSessionSwitcherRow[]> {
  const payload = await requestOysterunSessionSurface<{ sessions?: StoppedRowPayload[] }>(
    '/sessions/history?include_previews=0',
    { method: 'GET' }
  );
  return (Array.isArray(payload.sessions) ? payload.sessions : []).map((row) => ({
    ...row,
    kind: 'history',
    running: false,
    provider_lifecycle_active: false,
    started_at: row.started_at || row.created_at || null,
    matrix_room_id: row.matrix_room_id || null,
    resume_supported: row.resume_supported === true,
    resume_unavailable_reason: row.resume_unavailable_reason || null,
    restore_failed: row.restore_failed === true,
    restore_failed_reason: row.restore_failed_reason || null,
    restore_failed_oom_confirmed: row.restore_failed_oom_confirmed === true,
    manual_start_supported: row.manual_start_supported === true,
    manual_start_setup_reason: row.manual_start_setup_reason || null,
    status: 'loading',
    last_message_preview: null,
  }));
}

export async function readOysterunStoppedSessionPreviews(): Promise<Map<string, StoppedPreview>> {
  const decoration = await requestOysterunSessionSurface<{ previews?: StoppedPreview[] }>(
    '/sessions/previews'
  );
  return new Map((decoration.previews || []).map((preview) => [preview.session_id, preview]));
}

export function withOysterunStoppedSessionPreview(
  row: OysterunSessionSwitcherRow,
  preview: StoppedPreview | undefined
): OysterunSessionSwitcherRow {
  if (!preview) return { ...row, status: 'unavailable' };
  return {
    ...row,
    status: preview.status || 'ready',
    last_message_preview: preview.last_message_preview || null,
    matrix_room_id: preview.matrix_room_id || row.matrix_room_id,
    latest_completed_event_id: preview.latest_completed_event_id || null,
    latest_completed_stream_seq: preview.latest_completed_stream_seq,
    read_through_stream_seq: preview.read_through_stream_seq,
    has_unread_completed_message: preview.has_unread_completed_message === true,
  };
}

const CONNECTION_SETTLE_LIMIT_MS = 15_000;

function connectionSettled(status: {
  active_path_kind?: string;
  retry_quiesced?: boolean;
}): boolean {
  return status.active_path_kind !== 'bootstrap' || status.retry_quiesced === true;
}

// The sidebar's read waits for the connection; the Sessions page does not: start-up requests share the tunnel
// (P453). A connection that never settles must not hide Stopped for good.
export function whenOysterunConnectionSettled(): Promise<void> {
  if (connectionSettled(getManagedHostConnectionStatus())) return Promise.resolve();
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    const finish = () => {
      clearTimeout(limit);
      stop?.();
      resolve();
    };
    const limit = setTimeout(finish, CONNECTION_SETTLE_LIMIT_MS);
    stop = subscribeManagedHostConnectionStatus((status: Parameters<typeof connectionSettled>[0]) => {
      if (connectionSettled(status)) finish();
    });
  });
}
