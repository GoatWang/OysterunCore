// P404 (copied from v1.6.0-beta.32 dev/client/web/src/scheduler-datetime.mjs): date and time logic of the Scheduler date-time picker (End time, Time, Once at).
// Values are wall-clock parts in the schedule's (Host) time zone: { y, m, d, h, min }. The first
// run is computed with the Host's own rule code, so the picker checks the same rule the Host
// enforces on save (host-service/scheduler-time-window.mjs validateScheduleWindow).
import {
  computeNextScheduleRunAt,
  computeNextScheduleRuns,
  cronExpressionFromSimpleRule,
  matchSimpleRuleFromCron,
  parseCronExpression,
} from "../../../../../../../host-service/scheduler-rule-model.mjs";

export {
  cronExpressionFromSimpleRule,
  matchSimpleRuleFromCron,
  parseCronExpression,
};

export const END_TIME_HINT_EMPTY =
  "No end time: this schedule keeps running until you turn it off.";
export const END_TIME_HINT_SET =
  "After this time no new runs start. A run that has already started still finishes.";
export const END_TIME_ERROR_PAST =
  "This end time has already passed. Choose a later time, or clear it.";
export const ONCE_AT_ERROR_PAST =
  "This time has already passed. Choose a later time.";
// Selecting only a date keeps the whole day (Owner Q5 A).
export const DATE_ONLY_DEFAULT_TIME = Object.freeze({ h: 23, min: 59 });

const pad = (value) => String(value).padStart(2, "0");

export function partsKey(parts) {
  return (
    parts.y * 1e8 + parts.m * 1e6 + parts.d * 1e4 + parts.h * 100 + parts.min
  );
}

export function dayKey(parts) {
  return parts.y * 1e4 + parts.m * 100 + parts.d;
}

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function weekdayOf(parts) {
  return new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
}

export function addMonths(view, delta) {
  const index = view.y * 12 + (view.m - 1) + delta;
  return { y: Math.floor(index / 12), m: (index % 12) + 1 };
}

export function addDays(parts, delta) {
  const date = new Date(Date.UTC(parts.y, parts.m - 1, parts.d + delta));
  return {
    ...parts,
    y: date.getUTCFullYear(),
    m: date.getUTCMonth() + 1,
    d: date.getUTCDate(),
  };
}

// Leading blank cells (week starts on Sunday, as in the mock) and the days of the month.
export function monthGrid(view) {
  const leading = weekdayOf({ y: view.y, m: view.m, d: 1 });
  const days = Array.from({ length: daysInMonth(view.y, view.m) }, (_, i) => ({
    y: view.y,
    m: view.m,
    d: i + 1,
  }));
  return { leading, days };
}

export function zonedParts(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`Invalid date/time: ${value}`);
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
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
}

// Wall-clock parts in timeZone -> ISO instant. Same iteration as the Host's zonedLocalToUtcIso:
// a time skipped by a daylight-saving jump resolves to the instant just after the jump, and a
// repeated hour resolves to its first occurrence.
export function zonedPartsToIso(parts, timeZone) {
  const wall = Date.UTC(parts.y, parts.m - 1, parts.d, parts.h, parts.min);
  let utc = wall;
  for (let i = 0; i < 4; i += 1) {
    const seen = zonedParts(new Date(utc), timeZone);
    const offset =
      Date.UTC(seen.y, seen.m - 1, seen.d, seen.h, seen.min) - utc;
    const next = wall - offset;
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc).toISOString();
}

export function timeTokenToParts(token) {
  const match = String(token || "").match(/^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);
  if (!match) throw new Error(`Time must use HH:mm: ${token}`);
  return { h: Number(match[1]), min: Number(match[2]) };
}

export function partsToTimeToken(parts) {
  return `${pad(parts.h)}:${pad(parts.min)}`;
}

export function selectDay(draft, day) {
  const time = draft ? { h: draft.h, min: draft.min } : DATE_ONLY_DEFAULT_TIME;
  return { y: day.y, m: day.m, d: day.d, h: time.h, min: time.min };
}

export function setHour12(draft, hour12) {
  const pm = draft.h >= 12;
  return { ...draft, h: (hour12 % 12) + (pm ? 12 : 0) };
}

export function setHour24(draft, hour) {
  return { ...draft, h: hour };
}

export function setMinute(draft, minute) {
  return { ...draft, min: minute };
}

export function setMeridiem(draft, meridiem) {
  return { ...draft, h: (draft.h % 12) + (meridiem === "PM" ? 12 : 0) };
}

export function uses12HourClock(locale) {
  const cycle = new Intl.DateTimeFormat(locale, { hour: "numeric" })
    .resolvedOptions().hourCycle;
  return cycle === "h12" || cycle === "h11";
}

// Wall parts are formatted as UTC so no further time-zone shift is applied.
const wallDate = (parts) =>
  new Date(Date.UTC(parts.y, parts.m - 1, parts.d, parts.h || 0, parts.min || 0));

// The same options as the Scheduler "Next run" line.
export function formatDateLabel(parts, locale) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(wallDate(parts));
}

export function formatTimeLabel(parts, locale) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
  }).format(wallDate(parts));
}

export function formatFullLabel(parts, nowParts, locale) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(parts.y === nowParts.y ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(wallDate(parts));
}

export function formatMonthLabel(view, locale) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(wallDate({ y: view.y, m: view.m, d: 1 }));
}

export function formatDayAccessibleLabel(parts, locale) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(wallDate(parts));
}

export function weekdayInitials(locale) {
  return Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "narrow" }).format(
      new Date(Date.UTC(2026, 0, 4 + i))
    )
  );
}

// The first run the Host would accept after now (and after start_at, when the schedule has one).
export function firstRunIso(rule, { now, startAt = null }) {
  const floor = Math.max(
    Date.parse(now),
    startAt ? Date.parse(startAt) : -Infinity
  );
  try {
    return computeNextScheduleRunAt(rule, { after: new Date(floor) });
  } catch {
    return null;
  }
}

// P585: Next 1-3 runs for the Cron / Schedule preview in the Host's timezone.
export function nextRunsIso(rule, { now, startAt = null, count = 3 }) {
  const floor = Math.max(
    Date.parse(now),
    startAt ? Date.parse(startAt) : -Infinity
  );
  try {
    return computeNextScheduleRuns(rule, { after: new Date(floor), count });
  } catch {
    return [];
  }
}

export function endTimeErrorBeforeFirstRun(firstRunLabel) {
  return `End time must be after the first run (${firstRunLabel}). Otherwise this schedule would never run.`;
}

// "" when valid; otherwise "past" or "before_first_run" (P394 rules, as the Host checks them).
export function endAtProblem(endIso, { now, firstRun }) {
  if (!endIso) return "";
  if (Date.parse(endIso) <= Date.parse(now)) return "past";
  if (firstRun && Date.parse(endIso) <= Date.parse(firstRun)) {
    return "before_first_run";
  }
  return "";
}

export function onceAtProblem(onceIso, { now }) {
  if (!onceIso) return "";
  return Date.parse(onceIso) <= Date.parse(now) ? "past" : "";
}

// Host save errors that belong under a date-time row instead of the page banner.
export function dateTimeFieldForHostError(message, ruleType) {
  const text = String(message || "");
  if (/end_at must be later than now/.test(text)) {
    return { field: "end_at", problem: "past" };
  }
  if (/end_at must be later than the first matching run/.test(text)) {
    return { field: "end_at", problem: "before_first_run" };
  }
  if (
    ruleType === "once" &&
    /must have a future next run/.test(text)
  ) {
    return { field: "once_at", problem: "past" };
  }
  return null;
}
