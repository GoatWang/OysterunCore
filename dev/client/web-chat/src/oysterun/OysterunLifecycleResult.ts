// P450: the one plain-language result of the latest update, Beta install or
// Host restart (Host field `lifecycle_result`, host-service/lifecycle-result.mjs).
// The progress overlay, the Sessions-page notice after sign-in and P437's
// notice in other signed-in places all read this same result; none of them
// writes its own wording.

export type OysterunLifecycleResultProblem =
  | { kind: 'session'; session_id: string; session_name: string; reason: string; reason_code?: string | null }
  | { kind: 'connection' | 'check'; reason: string; reason_code?: string | null };

export type OysterunLifecycleResult = {
  schema: 'oysterun.lifecycle_result.v1';
  operation_id: string;
  kind: 'update' | 'restart';
  channel?: string | null;
  outcome: 'succeeded' | 'succeeded_with_problem' | 'rolled_back' | 'not_started' | 'needs_action' | 'needs_manual_check';
  severity: 'success' | 'error';
  headline: string;
  summary: string;
  details: string[];
  failed_step: { number: number; total: number; stage: string | null; label: string } | null;
  reason: string | null;
  problems: OysterunLifecycleResultProblem[];
  action: { kind: string; label: string; title?: string; confirmation?: string; target_version?: string;
    new_sessions?: Array<{ session_id: string; session_name: string }>; recovery_prompt?: string } | null;
  from_version: string | null;
  target_version: string | null;
  current_version: string | null;
  restart_attempted: boolean;
  // The result was completed after the Host process that answers now started,
  // so it describes the restart the reader just went through.
  belongs_to_current_host?: boolean;
  notice_after_sign_in: boolean;
  // P785: the Host decides the notice button; null = no button (the person has nothing to do).
  notice_action?: { kind: 'copy_recovery_prompt'; label: string; recovery_prompt: string }
    | { kind: 'open_update_section'; label: string } | null;
  completed_at: string | null;
};

// The Update block of Host Preferences; the notice button opens it.
export const OYSTERUN_UPDATE_SECTION_HREF = '/app/settings?section=update';
export const OYSTERUN_RECOVERY_PROMPT_COPIED = 'Recovery prompt copied.';

// The notice lives only in page memory and stays until ×, so its Update
// button changes page inside the app. The sign-in boundary sits outside the
// router; the router registers its navigation here. Before it does, the button
// loads the page.
let inAppNavigate: ((href: string) => void) | null = null;
export function setOysterunLifecycleResultNavigate(navigate: ((href: string) => void) | null): void {
  inAppNavigate = navigate;
}
export function openOysterunLifecycleResultHref(href: string): void {
  if (inAppNavigate) inAppNavigate(href);
  else window.location.assign(href);
}

const SEEN_STORAGE_KEY = 'oysterun.lifecycleResult.seen.v1';
const SEEN_LIMIT = 20;

export function readOysterunLifecycleResult(value: unknown): OysterunLifecycleResult | null {
  const result = value as OysterunLifecycleResult | null;
  if (
    !result
    || typeof result !== 'object'
    || result.schema !== 'oysterun.lifecycle_result.v1'
    || typeof result.operation_id !== 'string'
    || typeof result.headline !== 'string'
    || !Array.isArray(result.details)
  ) return null;
  return result;
}

// One result is one notice: the same operation and completion is shown once.
export function oysterunLifecycleResultKey(result: OysterunLifecycleResult): string {
  return `${result.operation_id}:${result.completed_at || ''}`;
}

function readSeen(storage: Pick<Storage, 'getItem'> | null): string[] {
  try {
    const parsed = JSON.parse(storage?.getItem(SEEN_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function isOysterunLifecycleResultSeen(
  result: OysterunLifecycleResult,
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): boolean {
  return readSeen(storage).includes(oysterunLifecycleResultKey(result));
}

function isUnresolvedOysterunLifecycleResult(result: OysterunLifecycleResult): boolean {
  return result.outcome === 'needs_action' || result.outcome === 'needs_manual_check';
}

// Called when the person closes the notice (×) or sees the result in the
// overlay of the page that started the action.
export function markOysterunLifecycleResultSeen(
  result: OysterunLifecycleResult,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultStorage(),
): void {
  if (!storage) return;
  const key = oysterunLifecycleResultKey(result);
  const seen = readSeen(storage).filter((entry) => entry !== key);
  try {
    storage.setItem(SEEN_STORAGE_KEY, JSON.stringify([...seen, key].slice(-SEEN_LIMIT)));
  } catch {
    // A full or blocked storage only means the notice may be shown again.
  }
}

// P450: the page that started an update or restart shows its result in the
// overlay; the same result is not repeated as a top notice on that page (P437
// shows the latest result when a signed-in page reconnects).
let overlayOperationId = '';
export function claimOysterunLifecycleResultForOverlay(operationId: string): void {
  overlayOperationId = operationId;
}

// A top-of-page notice for a result the person has not seen yet: after
// sign-in on the Sessions page, or (P437) in any other signed-in place. A
// failure the person watched in the overlay never becomes a page notice.
export function shouldShowOysterunLifecycleResultNotice(
  result: OysterunLifecycleResult | null,
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): result is OysterunLifecycleResult {
  // A completed result left from an earlier operation (for example before a
  // plain terminal restart that records none) is not announced as this
  // restart's. An unresolved exception still needs the person's attention,
  // even when the Host process answering now started after it was recorded.
  return Boolean(result && result.notice_after_sign_in &&
    (result.belongs_to_current_host === true || isUnresolvedOysterunLifecycleResult(result)) &&
    result.operation_id !== overlayOperationId && !isOysterunLifecycleResultSeen(result, storage));
}

export type OysterunLifecycleResultNotice = {
  key: string;
  error: boolean;
  title: string;
  lines: string[];
  // Opens the Update block, or copies the recovery prompt; none when the person has nothing to do (P785).
  action: { label: string; href: string } | { label: string; copyText: string } | null;
};

// P785 (Owner 2026-12-08 A): only the Host's notice_action gives a button; the page does not infer one.
function noticeAction(result: OysterunLifecycleResult): OysterunLifecycleResultNotice['action'] {
  const action = result.notice_action;
  if (action?.kind === 'copy_recovery_prompt' && action.recovery_prompt) {
    return { label: action.label, copyText: action.recovery_prompt };
  }
  if (action?.kind === 'open_update_section') return { label: action.label, href: OYSTERUN_UPDATE_SECTION_HREF };
  return null;
}

// The notice stays until ×; it is the one exception to the 4-second rule for
// success messages (Owner 2026-11-01).
export function buildOysterunLifecycleResultNotice(result: OysterunLifecycleResult): OysterunLifecycleResultNotice {
  return {
    key: oysterunLifecycleResultKey(result),
    error: result.severity === 'error',
    title: result.headline,
    // A success says what is running now; a failure's details already say it.
    lines: result.outcome === 'succeeded' || result.outcome === 'succeeded_with_problem'
      ? [result.summary, ...result.details]
      : result.details.length ? result.details : [result.summary],
    action: noticeAction(result),
  };
}
