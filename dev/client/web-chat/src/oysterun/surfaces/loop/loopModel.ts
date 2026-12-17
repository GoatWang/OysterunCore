import type {
  OysterunSessionLoopDraftPayload,
  OysterunSessionLoopSchedule,
} from '../../OysterunHostClient';

export type LoopDraft = {
  id: string;
  intervalHours: string;
  intervalMinutes: string;
  intervalSeconds: string;
  commandText: string;
  startAt: string;
  endAt: string;
  enabled: boolean;
};

export const loopReasonLabel = (reason?: string | null): string => {
  if (reason === 'checking_definition_availability') {
    return 'Checking the shared Loop definition. Enabled intent is preserved.';
  }
  if (reason === 'definition_unavailable_confirmed') {
    return 'Definition unavailable. This Loop is suspended without changing enabled intent.';
  }
  return '';
};

const integerPart = (value: string, field: string, max?: number): number => {
  const normalized = Number(value);
  if (!Number.isInteger(normalized) || normalized < 0 || (max !== undefined && normalized > max)) {
    const range = max === undefined ? 'a non-negative integer' : `between 0 and ${max}`;
    throw new Error(`${field} must be ${range}`);
  }
  return normalized;
};

export const parseLoopInterval = (value: string) => {
  const match = value
    .trim()
    .toLowerCase()
    .match(/^([1-9][0-9]*)([smhd])$/);
  if (!match) return { hours: 1, minutes: 0, seconds: 0 };
  const amount = Number(match[1]);
  const unit = match[2];
  const secondsByUnit = { d: 86400, h: 3600, m: 60, s: 1 } as const;
  const totalSeconds = amount * secondsByUnit[unit as keyof typeof secondsByUnit];
  return {
    hours: Math.floor(totalSeconds / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
  };
};

export const buildLoopInterval = (hours: string, minutes: string, seconds: string): string => {
  const normalizedHours = integerPart(hours, 'Hours');
  const normalizedMinutes = integerPart(minutes, 'Minutes', 59);
  const normalizedSeconds = integerPart(seconds, 'Seconds', 59);
  const totalSeconds = normalizedHours * 3600 + normalizedMinutes * 60 + normalizedSeconds;
  if (totalSeconds <= 0) throw new Error('Interval must be at least 1 second');
  if (normalizedSeconds > 0) return `${totalSeconds}s`;
  if (normalizedHours > 0 && normalizedMinutes === 0) return `${normalizedHours}h`;
  return `${totalSeconds / 60}m`;
};

export const formatLoopInterval = (value: string): string => {
  const interval = parseLoopInterval(value);
  return (
    [
      interval.hours ? `${interval.hours}h` : '',
      interval.minutes ? `${interval.minutes}m` : '',
      interval.seconds ? `${interval.seconds}s` : '',
    ]
      .filter(Boolean)
      .join(' ') || '1s'
  );
};

// P573: the editor's Start/End are wall-clock times in the Host's time zone (P031), as the Scheduler editor's
// (schedulerDateTime zonedParts / zonedPartsToIso; same method, kept here so this module loads on its own).
const pad = (part: number) => String(part).padStart(2, '0');
const zonedWallParts = (date: Date, timezone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return {
    y: Number(parts.year),
    m: Number(parts.month),
    d: Number(parts.day),
    h: Number(parts.hour),
    min: Number(parts.minute),
  };
};

/** A stored instant as the editor's 'YYYY-MM-DDTHH:mm' in the Host zone. */
export const formatLoopDateTimeLocal = (value: string | null | undefined, timezone: string): string => {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const p = zonedWallParts(date, timezone);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.min)}`;
};

// The editor's 'YYYY-MM-DDTHH:mm' read as a wall-clock time in the Host zone. A time skipped by a daylight-saving
// jump resolves to the instant just after it; a repeated hour to its first occurrence (as zonedPartsToIso).
const readDate = (value: string, field: string, timezone: string): string | null => {
  const normalized = value.trim();
  if (!normalized) return null;
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) throw new Error(`${field} must be a valid date/time`);
  const [y, m, d, h, min] = match.slice(1).map(Number);
  const wall = Date.UTC(y, m - 1, d, h, min);
  if (!Number.isFinite(wall)) throw new Error(`${field} must be a valid date/time`);
  let utc = wall;
  for (let i = 0; i < 4; i += 1) {
    const seen = zonedWallParts(new Date(utc), timezone);
    const next = wall - (Date.UTC(seen.y, seen.m - 1, seen.d, seen.h, seen.min) - utc);
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc).toISOString();
};

export const createLoopDraft = (row: OysterunSessionLoopSchedule | undefined, timezone: string): LoopDraft => {
  const interval = parseLoopInterval(row?.interval_token || '1h');
  return {
    id: row?.id || '__new__',
    intervalHours: String(interval.hours),
    intervalMinutes: String(interval.minutes),
    intervalSeconds: String(interval.seconds),
    commandText: row?.command_text || '',
    startAt: formatLoopDateTimeLocal(row?.start_at || new Date().toISOString(), timezone),
    endAt: formatLoopDateTimeLocal(row?.end_at || '', timezone),
    enabled: row?.enabled === true,
  };
};

/**
 * P506 G7: an edit sends only the fields the user changed since the form opened,
 * so a change made elsewhere to another field is kept.
 */
export const loopDraftChangedPayload = (
  draft: LoopDraft,
  base: LoopDraft,
  timezone: string
): Partial<OysterunSessionLoopDraftPayload> => {
  const next = loopDraftPayload(draft, timezone);
  let before: OysterunSessionLoopDraftPayload | undefined;
  try {
    before = loopDraftPayload(base, timezone);
  } catch {
    return next;
  }
  const changed: Partial<OysterunSessionLoopDraftPayload> = {};
  (Object.keys(next) as Array<keyof OysterunSessionLoopDraftPayload>).forEach((key) => {
    if (next[key] !== before?.[key]) Object.assign(changed, { [key]: next[key] });
  });
  return changed;
};

export const loopDraftPayload = (draft: LoopDraft, timezone: string): OysterunSessionLoopDraftPayload => {
  const commandText = draft.commandText.trim();
  if (!commandText) throw new Error('Command / prompt is required');
  const startAt = readDate(draft.startAt, 'Start time', timezone);
  const endAt = readDate(draft.endAt, 'End time', timezone);
  // P550: the Host refuses these times too.
  if (startAt && endAt && Date.parse(endAt) <= Date.parse(startAt)) {
    throw new Error('End time must be after the start time');
  }
  return {
    interval: buildLoopInterval(draft.intervalHours, draft.intervalMinutes, draft.intervalSeconds),
    command_text: commandText,
    start_at: startAt,
    end_at: endAt,
    enabled: draft.enabled,
  };
};
