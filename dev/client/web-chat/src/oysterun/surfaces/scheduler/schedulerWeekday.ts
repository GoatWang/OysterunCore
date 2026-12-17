// P538 (release HP A4-022) & P585 (weekly multi-day chips): the Host stores a weekly
// rule's days as numbers, Sunday = 0 … Saturday = 6 (host-service/scheduler-rule-model.mjs);
// older rules and the page's own draft use day names. Both are read; anything else is an
// error, never a silent Tuesday.
export const SCHEDULER_WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type SchedulerWeekday = (typeof SCHEDULER_WEEKDAYS)[number];

const BY_HOST_INDEX: readonly SchedulerWeekday[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

const SHORT_LABEL_BY_INDEX = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export const SCHEDULER_WEEKDAY_CHIPS: readonly {
  index: number;
  value: SchedulerWeekday;
  short: string;
}[] = BY_HOST_INDEX.map((value, index) => ({
  index,
  value,
  short: SHORT_LABEL_BY_INDEX[index],
}));

export function schedulerWeekdayToIndex(value: SchedulerWeekday): number {
  const index = BY_HOST_INDEX.indexOf(value);
  if (index < 0) throw new Error(`Unsupported weekday: ${String(value)}`);
  return index;
}

export function schedulerWeekdayIndexToName(index: number): SchedulerWeekday {
  if (!Number.isInteger(index) || index < 0 || index > 6) {
    throw new Error(`Unsupported weekday index: ${String(index)}`);
  }
  return BY_HOST_INDEX[index];
}

export function normalizeSchedulerWeekday(value: unknown): SchedulerWeekday {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6) {
    return BY_HOST_INDEX[value];
  }
  const token = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (/^[0-6]$/.test(token)) return BY_HOST_INDEX[Number(token)];
  const match = SCHEDULER_WEEKDAYS.find((day) => day === token || day.slice(0, 3) === token);
  if (!match) throw new Error(`Unsupported weekday in the saved schedule: ${String(value)}`);
  return match;
}

/**
 * P585: All weekdays a weekly schedule runs on, deduplicated and sorted Sun(0)–Sat(6).
 * A new or non-weekly rule defaults to Tuesday.
 */
export function schedulerWeekdaysFromRule(rule: {
  type?: unknown;
  weekdays?: unknown;
  weekday?: unknown;
}): SchedulerWeekday[] {
  if (rule.type === 'every_tuesday') return ['tuesday'];
  if (rule.type !== 'weekly') return ['tuesday'];
  const rawList = Array.isArray(rule.weekdays) ? rule.weekdays : [rule.weekday];
  if (rawList.length === 0) {
    throw new Error('Unsupported weekday in the saved schedule: []');
  }
  const uniqueIndices = [...new Set(rawList.map((item) => schedulerWeekdayToIndex(normalizeSchedulerWeekday(item))))]
    .sort((a, b) => a - b);
  return uniqueIndices.map((index) => BY_HOST_INDEX[index]);
}

/** The primary weekday a schedule's rule runs on; a new or non-weekly rule shows Tuesday. */
export function schedulerWeekdayFromRule(rule: {
  type?: unknown;
  weekdays?: unknown;
  weekday?: unknown;
}): SchedulerWeekday {
  return schedulerWeekdaysFromRule(rule)[0];
}

export function formatSchedulerWeekdaysSummary(weekdays: readonly SchedulerWeekday[]): string {
  if (!weekdays.length) return 'Tuesday';
  if (weekdays.length === 1) {
    const day = weekdays[0];
    return day.charAt(0).toUpperCase() + day.slice(1);
  }
  return [...new Set(weekdays.map(schedulerWeekdayToIndex))]
    .sort((a, b) => a - b)
    .map((index) => SHORT_LABEL_BY_INDEX[index])
    .join(', ');
}
