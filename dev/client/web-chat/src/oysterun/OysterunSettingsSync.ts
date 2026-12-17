// P506 G7 (docs/_CLIENT_STATE_SYNC.md): the rules the four settings pages share
// (Loop, Scheduler, Host Preferences, Session Profile).

export type OysterunHostSettingsScope = 'loops' | 'scheduler' | 'host_preferences' | 'session_profile';
export type OysterunHostSettingsChange = {
  scope: OysterunHostSettingsScope | 'all';
  sessionId: string | null;
};

const SCOPES = new Set<string>(['loops', 'scheduler', 'host_preferences', 'session_profile']);

/** The Host's "settings changed" message on the Sessions list stream, or null for any other message. */
export function readOysterunHostSettingsChange(payload: unknown): OysterunHostSettingsChange | null {
  const message = payload as { change_kinds?: unknown; settings_scope?: unknown; affected_session_ids?: unknown };
  if (!Array.isArray(message?.change_kinds) || !message.change_kinds.includes('settings_changed')) return null;
  const scope = typeof message.settings_scope === 'string' ? message.settings_scope : '';
  if (!SCOPES.has(scope)) return null;
  const sessionIds = Array.isArray(message.affected_session_ids) ? message.affected_session_ids : [];
  const sessionId = typeof sessionIds[0] === 'string' && sessionIds[0] ? sessionIds[0] : null;
  return { scope: scope as OysterunHostSettingsScope, sessionId };
}

/** Whether a page showing `scope` (of one Session, when given) reads its data again. */
export function oysterunHostSettingsChangeApplies(
  change: OysterunHostSettingsChange,
  scope: OysterunHostSettingsScope,
  sessionId?: string | null
): boolean {
  if (change.scope !== 'all' && change.scope !== scope) return false;
  return !(sessionId && change.sessionId && change.sessionId !== sessionId);
}

type Fields = Record<string, unknown>;
const isPlainObject = (value: unknown): value is Fields =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * A save sends only the fields that differ from what the page last read from
 * the Host; the Host keeps every field left out. Keys in `nested` are compared
 * one level deeper per key, and so are the objects inside them.
 */
export function changedOysterunSettingsFields(
  next: Fields,
  before: Fields,
  nested: ReadonlySet<string> = new Set(),
  depth = 0
): Fields {
  const changed: Fields = {};
  Object.keys(next).forEach((key) => {
    if (JSON.stringify(next[key]) === JSON.stringify(before[key])) return;
    const recurse =
      (depth === 0 ? nested.has(key) : true) && isPlainObject(next[key]) && isPlainObject(before[key]);
    changed[key] = recurse
      ? changedOysterunSettingsFields(next[key] as Fields, before[key] as Fields, nested, depth + 1)
      : next[key];
  });
  return changed;
}

/**
 * The Host's latest values for a form read again while open: every field the
 * user has not changed since the last read takes the new value; the user's
 * unsaved edits stay.
 */
export function mergeOysterunSettingsRead<T extends object>(current: T, lastRead: T | null, latest: T): T {
  if (!lastRead) return latest;
  const merged = { ...latest } as Record<string, unknown>;
  const now = current as Record<string, unknown>;
  const before = lastRead as Record<string, unknown>;
  Object.keys(latest).forEach((key) => {
    if (JSON.stringify(now[key]) !== JSON.stringify(before[key])) merged[key] = now[key];
  });
  return merged as T;
}
