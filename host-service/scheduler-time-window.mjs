import { computeNextScheduleRunAt } from './scheduler-rule-model.mjs';

export function normalizeScheduleBoundary(value, field) {
  if (value === null || value === undefined || value === '') return null;
  const match = typeof value === 'string' && value.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/i);
  const time = match ? Date.parse(value.trim()) : NaN;
  if (!match || !Number.isFinite(time) || Number(match[2]) < 1 || Number(match[2]) > 12 ||
      Number(match[3]) < 1 || Number(match[3]) > new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate() ||
      Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] || 0) > 59) {
    throw new Error(`${field} must be a valid ISO date/time with timezone`);
  }
  return new Date(time).toISOString();
}

export function normalizeScheduleWindow({ start_at, end_at } = {}) {
  const start = normalizeScheduleBoundary(start_at, 'start_at');
  const end = normalizeScheduleBoundary(end_at, 'end_at');
  if (start && end && start > end) throw new Error('start_at must not be later than end_at');
  return { start_at: start, end_at: end };
}

export function nextScheduleRunInWindow(rule, window, after) {
  const floor = Math.max(Date.parse(after), window.start_at ? Date.parse(window.start_at) : -Infinity);
  const next = computeNextScheduleRunAt(rule, { after: new Date(floor) });
  return next && (!window.end_at || next < window.end_at) ? next : null;
}

// P612: a schedule being turned off (for example an ended once schedule) needs no future run.
export function validateScheduleWindow(rule, window, now, { requireFutureRun = true } = {}) {
  if (window.end_at && Date.parse(window.end_at) <= Date.parse(now)) throw new Error('end_at must be later than now');
  const first = computeNextScheduleRunAt(rule, { after: new Date(Math.max(Date.parse(now), window.start_at ? Date.parse(window.start_at) : -Infinity)) });
  if (window.end_at && first && window.end_at <= first) throw new Error('end_at must be later than the first matching run');
  if (!first && requireFutureRun) throw new Error('Host schedule must have a future next run after start_at');
  return first;
}

// Apply time-dependent state after reading cached rows as well as after restart.
export function applyScheduleWindow(schedule, now) {
  if (!schedule.end_at || Date.parse(now) < Date.parse(schedule.end_at)) return schedule;
  return { ...schedule, status: 'expired', next_run_at: null, availability_state: 'expired',
    availability_reason: 'end_at_reached', stop_reason: 'end_at_reached' };
}

export function scheduleWindowAllowsRun(schedule, now) {
  const time = Date.parse(now);
  return (!schedule.start_at || time >= Date.parse(schedule.start_at)) &&
    (!schedule.end_at || time < Date.parse(schedule.end_at));
}
