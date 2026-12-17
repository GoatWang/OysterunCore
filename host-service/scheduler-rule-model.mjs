const WEEKDAY_INDEX = Object.freeze({
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
});

const WEEKDAY_LABELS = Object.freeze([
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
]);

const WEEKDAY_SHORT_LABELS = Object.freeze([
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
]);

function normalizeRequiredString(value, fieldName) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function normalizeOptionalString(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return String(value).trim() || null;
  return value.trim() || null;
}

function assertValidDate(date, fieldName) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new Error(`${fieldName} must be a valid date/time`);
  }
}

export function getHostSystemTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

// P558 (Assistant decision, option A): schedules run in this Host's time zone
// (P031). A requested time zone (CLI --timezone, API or Agent) is accepted only
// when it is the Host's own; anything else is refused, never changed silently.
export function assertRequestedTimezoneIsHost(requested, hostTimezone = getHostSystemTimezone()) {
  const value = normalizeOptionalString(requested);
  if (!value) return;
  const canonical = (zone) => new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  let requestedZone;
  try {
    requestedZone = canonical(value);
  } catch {
    throw new Error(`Unsupported time zone ${value}. Schedules run in this Host's time zone, ${hostTimezone}.`);
  }
  if (requestedZone !== canonical(hostTimezone)) {
    throw new Error(`Schedules run in this Host's time zone, ${hostTimezone}. Omit the time zone or use ${hostTimezone}.`);
  }
}

export function normalizeHostTimezone(value = null) {
  const timezone = normalizeOptionalString(value) || getHostSystemTimezone();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
  } catch (err) {
    throw new Error(`Unsupported Host timezone ${timezone}: ${err.message}`);
  }
  return timezone;
}

function getZonedParts(date, timezone) {
  assertValidDate(date, "date");
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour12: false,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function getTimezoneOffsetMs(timezone, date) {
  const parts = getZonedParts(date, timezone);
  const localAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  return localAsUtc - date.getTime();
}

function zonedLocalToUtcIso(timezone, parts) {
  let utcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second || 0
  );
  for (let i = 0; i < 4; i += 1) {
    const offsetMs = getTimezoneOffsetMs(timezone, new Date(utcMs));
    const nextUtcMs =
      Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second || 0
      ) - offsetMs;
    if (nextUtcMs === utcMs) break;
    utcMs = nextUtcMs;
  }
  return new Date(utcMs).toISOString();
}

function parseTimeOfDay(value) {
  const normalized = normalizeRequiredString(value, "schedule time");
  const match = normalized.match(/^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);
  if (!match) {
    throw new Error("schedule time must use HH:mm");
  }
  return {
    token: `${match[1].padStart(2, "0")}:${match[2]}`,
    hour: Number(match[1]),
    minute: Number(match[2]),
  };
}

function parseIsoOrLocalDateTime(value, timezone) {
  const normalized = normalizeRequiredString(value, "schedule date/time");
  if (/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(normalized)) {
    const date = new Date(normalized);
    assertValidDate(date, "schedule date/time");
    return date.toISOString();
  }
  const match = normalized.match(
    /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?$/
  );
  if (!match) {
    throw new Error("schedule date/time must be ISO or local YYYY-MM-DDTHH:mm");
  }
  return zonedLocalToUtcIso(timezone, {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6] || 0),
  });
}

function addLocalDays(parts, days) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  date.setUTCDate(date.getUTCDate() + days);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function localWeekdayIndex(parts) {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

function normalizeWeekday(value) {
  if (Number.isInteger(value) && value >= 0 && value <= 6) return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (/^[0-6]$/.test(normalized)) return Number(normalized);
    if (Object.prototype.hasOwnProperty.call(WEEKDAY_INDEX, normalized)) {
      return WEEKDAY_INDEX[normalized];
    }
  }
  throw new Error(`Unsupported weekday: ${value}`);
}

function normalizeWeekdays(value) {
  const raw = Array.isArray(value) ? value : [value];
  const weekdays = [...new Set(raw.map(normalizeWeekday))].sort(
    (a, b) => a - b
  );
  if (weekdays.length === 0) {
    throw new Error("weekly schedules require at least one weekday");
  }
  return weekdays;
}

function normalizeDayOfMonth(value) {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string"
      ? Number(value.trim())
      : NaN;
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 31) {
    return numeric;
  }
  throw new Error(`Unsupported day of month: ${value}`);
}

function getDaysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseCronField(token, min, max, { isDow = false, fieldName = "field" } = {}) {
  if (typeof token !== "string" || !token || !/^[0-9*,\-/]+$/.test(token)) {
    throw new Error(`Invalid cron ${fieldName} field: "${token}"`);
  }
  const values = new Set();
  for (const segment of token.split(",")) {
    if (!segment) {
      throw new Error(`Empty cron ${fieldName} segment in "${token}"`);
    }
    const stepParts = segment.split("/");
    if (stepParts.length > 2) {
      throw new Error(`Invalid cron ${fieldName} step syntax: "${segment}"`);
    }
    const rangePart = stepParts[0];
    const step = stepParts.length === 2 ? Number(stepParts[1]) : 1;
    if (
      stepParts.length === 2 &&
      (!/^[0-9]+$/.test(stepParts[1]) || !Number.isInteger(step) || step < 1)
    ) {
      throw new Error(`Cron ${fieldName} step must be a positive integer: "${segment}"`);
    }

    let start;
    let end;
    const upperLimit = isDow ? 7 : max;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (
        bounds.length !== 2 ||
        !/^[0-9]+$/.test(bounds[0]) ||
        !/^[0-9]+$/.test(bounds[1])
      ) {
        throw new Error(`Invalid cron ${fieldName} range: "${segment}"`);
      }
      start = Number(bounds[0]);
      end = Number(bounds[1]);
    } else {
      if (!/^[0-9]+$/.test(rangePart)) {
        throw new Error(`Invalid cron ${fieldName} value: "${segment}"`);
      }
      start = Number(rangePart);
      end = stepParts.length === 2 ? upperLimit : start;
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > upperLimit ||
      start > end
    ) {
      throw new Error(
        `Cron ${fieldName} value out of range (${min}-${upperLimit}): "${segment}"`
      );
    }

    for (let v = start; v <= end; v += step) {
      values.add(isDow && v === 7 ? 0 : v);
    }
  }
  if (values.size === 0) {
    throw new Error(`Cron ${fieldName} field matched no values: "${token}"`);
  }
  return Array.from(values).sort((a, b) => a - b);
}

/**
 * P585: Parse and validate a standard 5-field cron expression
 * (`minute hour day_of_month month day_of_week`).
 */
export function parseCronExpression(expression) {
  const normalized = normalizeRequiredString(expression, "cron expression");
  const fields = normalized.split(/\s+/).filter(Boolean);
  if (fields.length !== 5) {
    throw new Error(
      `Cron expression must have 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}`
    );
  }
  const [minToken, hourToken, domToken, monthToken, dowToken] = fields;
  const minutes = parseCronField(minToken, 0, 59, { fieldName: "minute" });
  const hours = parseCronField(hourToken, 0, 23, { fieldName: "hour" });
  const daysOfMonth = parseCronField(domToken, 1, 31, { fieldName: "day-of-month" });
  const months = parseCronField(monthToken, 1, 12, { fieldName: "month" });
  const daysOfWeek = parseCronField(dowToken, 0, 6, { isDow: true, fieldName: "day-of-week" });
  return {
    expression: fields.join(" "),
    fields,
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWildcard: domToken === "*",
    dowWildcard: dowToken === "*",
    monthWildcard: monthToken === "*",
  };
}

/**
 * P585: Convert a simple schedule rule (daily/weekly/monthly) to its canonical
 * 5-field cron expression. Returns null for `once`.
 */
export function cronExpressionFromSimpleRule(rule) {
  if (!rule || typeof rule !== "object") return null;
  const type = String(rule.type || "").trim().toLowerCase();
  if (type === "once") return null;
  if (type === "cron") {
    return parseCronExpression(rule.expression || rule.cron || "").expression;
  }
  const time = parseTimeOfDay(rule.time || rule.local_time || rule.time_of_day || "09:00");
  if (type === "daily") {
    return `${time.minute} ${time.hour} * * *`;
  }
  if (type === "weekly" || type === "every_tuesday") {
    const weekdays = normalizeWeekdays(
      type === "every_tuesday"
        ? ["tuesday"]
        : rule.weekdays || rule.selected_weekdays || rule.weekday || rule.day
    );
    return `${time.minute} ${time.hour} * * ${weekdays.join(",")}`;
  }
  if (type === "monthly") {
    const dom = normalizeDayOfMonth(rule.day_of_month ?? rule.month_day ?? rule.day ?? 1);
    return `${time.minute} ${time.hour} ${dom} * *`;
  }
  return null;
}

/**
 * P585: Match a 5-field cron expression back to a simple Daily, Weekly (multi-day),
 * or Monthly rule when representable without loss of precision; otherwise null.
 */
export function matchSimpleRuleFromCron(expression) {
  const parsed = typeof expression === "string" ? parseCronExpression(expression) : expression;
  if (!parsed || typeof parsed !== "object") return null;
  if (parsed.minutes.length !== 1 || parsed.hours.length !== 1 || !parsed.monthWildcard) {
    return null;
  }
  const time = `${String(parsed.hours[0]).padStart(2, "0")}:${String(parsed.minutes[0]).padStart(2, "0")}`;
  if (parsed.domWildcard && parsed.dowWildcard) {
    return { type: "daily", time };
  }
  if (parsed.domWildcard && !parsed.dowWildcard) {
    return { type: "weekly", weekdays: [...parsed.daysOfWeek], time };
  }
  if (!parsed.domWildcard && parsed.daysOfMonth.length === 1 && parsed.dowWildcard) {
    return { type: "monthly", day_of_month: parsed.daysOfMonth[0], time };
  }
  return null;
}

function advanceLocalMinute(parts) {
  let { year, month, day, hour, minute } = parts;
  minute += 1;
  if (minute >= 60) {
    minute = 0;
    hour += 1;
    if (hour >= 24) {
      hour = 0;
      const next = addLocalDays({ year, month, day }, 1);
      year = next.year;
      month = next.month;
      day = next.day;
    }
  }
  return { year, month, day, hour, minute };
}

export function computeNextCronRunAt(
  expressionOrParsed,
  { after = new Date(), timezone = getHostSystemTimezone() } = {}
) {
  const parsed =
    typeof expressionOrParsed === "string"
      ? parseCronExpression(expressionOrParsed)
      : expressionOrParsed;
  const normalizedTimezone = normalizeHostTimezone(timezone);
  const afterDate = after instanceof Date ? after : new Date(after);
  assertValidDate(afterDate, "after");
  const afterMs = afterDate.getTime();

  const monthSet = new Set(parsed.months);
  const domSet = new Set(parsed.daysOfMonth);
  const dowSet = new Set(parsed.daysOfWeek);
  const hourSet = new Set(parsed.hours);
  const minSet = new Set(parsed.minutes);

  const afterLocal = getZonedParts(afterDate, normalizedTimezone);
  const startYear = afterLocal.year;
  const maxYear = startYear + 8;
  let cursor = advanceLocalMinute({
    year: afterLocal.year,
    month: afterLocal.month,
    day: afterLocal.day,
    hour: afterLocal.hour,
    minute: afterLocal.minute,
  });

  let iterations = 0;
  while (cursor.year <= maxYear && iterations < 50000) {
    iterations += 1;
    if (!monthSet.has(cursor.month)) {
      const nextMonth = parsed.months.find((m) => m > cursor.month);
      if (nextMonth !== undefined) {
        cursor = { year: cursor.year, month: nextMonth, day: 1, hour: 0, minute: 0 };
      } else {
        cursor = { year: cursor.year + 1, month: parsed.months[0], day: 1, hour: 0, minute: 0 };
      }
      continue;
    }

    const daysInCurrentMonth = getDaysInMonth(cursor.year, cursor.month);
    if (cursor.day > daysInCurrentMonth) {
      const nextMonth = cursor.month === 12 ? 1 : cursor.month + 1;
      const nextYear = cursor.month === 12 ? cursor.year + 1 : cursor.year;
      cursor = { year: nextYear, month: nextMonth, day: 1, hour: 0, minute: 0 };
      continue;
    }

    const dow = localWeekdayIndex(cursor);
    const dayMatches =
      parsed.domWildcard && parsed.dowWildcard
        ? true
        : parsed.domWildcard
        ? dowSet.has(dow)
        : parsed.dowWildcard
        ? domSet.has(cursor.day)
        : domSet.has(cursor.day) || dowSet.has(dow);

    if (!dayMatches) {
      const nextDay = addLocalDays(cursor, 1);
      cursor = { ...nextDay, hour: 0, minute: 0 };
      continue;
    }

    if (!hourSet.has(cursor.hour)) {
      const nextHour = parsed.hours.find((h) => h > cursor.hour);
      if (nextHour !== undefined) {
        cursor = { ...cursor, hour: nextHour, minute: parsed.minutes[0] };
      } else {
        const nextDay = addLocalDays(cursor, 1);
        cursor = { ...nextDay, hour: parsed.hours[0], minute: parsed.minutes[0] };
      }
      continue;
    }

    if (!minSet.has(cursor.minute)) {
      const nextMinute = parsed.minutes.find((m) => m > cursor.minute);
      if (nextMinute !== undefined) {
        cursor = { ...cursor, minute: nextMinute };
      } else {
        const nextHour = parsed.hours.find((h) => h > cursor.hour);
        if (nextHour !== undefined) {
          cursor = { ...cursor, hour: nextHour, minute: parsed.minutes[0] };
        } else {
          const nextDay = addLocalDays(cursor, 1);
          cursor = { ...nextDay, hour: parsed.hours[0], minute: parsed.minutes[0] };
        }
      }
      continue;
    }

    const candidateIso = zonedLocalToUtcIso(normalizedTimezone, {
      year: cursor.year,
      month: cursor.month,
      day: cursor.day,
      hour: cursor.hour,
      minute: cursor.minute,
      second: 0,
    });
    if (Date.parse(candidateIso) > afterMs) {
      return candidateIso;
    }
    cursor = advanceLocalMinute(cursor);
  }
  throw new Error(
    `Cron expression "${parsed.expression}" has no valid upcoming run date within 8 years`
  );
}

export function computeNextScheduleRuns(
  rule,
  { after = new Date(), timezone = null, count = 3 } = {}
) {
  const limit = Math.max(1, Math.min(10, Number(count) || 3));
  const normalizedRule = normalizeScheduleRule(rule, { timezone });
  const runs = [];
  let cursor = after instanceof Date ? after : new Date(after);
  assertValidDate(cursor, "after");
  for (let i = 0; i < limit; i += 1) {
    const nextIso = computeNextScheduleRunAt(normalizedRule, {
      after: cursor,
      timezone: normalizedRule.timezone,
    });
    if (!nextIso) break;
    runs.push(nextIso);
    if (normalizedRule.type === "once") break;
    cursor = new Date(Date.parse(nextIso));
  }
  return runs;
}

export function normalizeScheduleRule(input, { timezone = null } = {}) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("schedule rule must be an object");
  }
  const normalizedTimezone = normalizeHostTimezone(input.timezone || timezone);
  const rawType = normalizeRequiredString(
    input.type || input.frequency || (input.cron || input.cron_expression ? "cron" : ""),
    "schedule rule type"
  ).toLowerCase();
  const type = rawType === "every_tuesday" ? "weekly" : rawType;
  if (type === "cron") {
    const parsed = parseCronExpression(
      input.expression || input.cron || input.cron_expression
    );
    return {
      type: "cron",
      expression: parsed.expression,
      timezone: normalizedTimezone,
      missed_run_policy: "skip_without_catch_up",
    };
  }
  if (type === "daily") {
    const time = parseTimeOfDay(
      input.time || input.local_time || input.time_of_day
    );
    return {
      type: "daily",
      time: time.token,
      timezone: normalizedTimezone,
      missed_run_policy: "skip_without_catch_up",
    };
  }
  if (type === "weekly") {
    const time = parseTimeOfDay(
      input.time || input.local_time || input.time_of_day
    );
    const weekdaySource =
      rawType === "every_tuesday"
        ? "tuesday"
        : input.weekdays ||
          input.selected_weekdays ||
          input.weekday ||
          input.day;
    return {
      type: "weekly",
      weekdays: normalizeWeekdays(weekdaySource),
      time: time.token,
      timezone: normalizedTimezone,
      missed_run_policy: "skip_without_catch_up",
    };
  }
  if (type === "monthly") {
    const time = parseTimeOfDay(
      input.time || input.local_time || input.time_of_day
    );
    return {
      type: "monthly",
      day_of_month: normalizeDayOfMonth(
        input.day_of_month ?? input.month_day ?? input.day ?? 1
      ),
      time: time.token,
      timezone: normalizedTimezone,
      missed_run_policy: "skip_without_catch_up",
    };
  }
  if (type === "once") {
    const at = parseIsoOrLocalDateTime(
      input.at || input.run_at || input.datetime || input.local_datetime,
      normalizedTimezone
    );
    return {
      type: "once",
      at,
      timezone: normalizedTimezone,
      missed_run_policy: "skip_without_catch_up",
    };
  }
  throw new Error(`Unsupported schedule rule type: ${rawType}`);
}

export function computeNextScheduleRunAt(
  rule,
  { after = new Date(), timezone = null } = {}
) {
  const normalizedRule = normalizeScheduleRule(rule, { timezone });
  const afterDate = after instanceof Date ? after : new Date(after);
  assertValidDate(afterDate, "after");
  const afterMs = afterDate.getTime();
  if (normalizedRule.type === "once") {
    return Date.parse(normalizedRule.at) > afterMs ? normalizedRule.at : null;
  }
  if (normalizedRule.type === "cron") {
    return computeNextCronRunAt(normalizedRule.expression, {
      after: afterDate,
      timezone: normalizedRule.timezone,
    });
  }
  const time = parseTimeOfDay(normalizedRule.time);
  const afterLocal = getZonedParts(afterDate, normalizedRule.timezone);
  if (normalizedRule.type === "monthly") {
    for (let offset = 0; offset <= 24; offset += 1) {
      const monthIndex = afterLocal.month - 1 + offset;
      const year = afterLocal.year + Math.floor(monthIndex / 12);
      const month = (monthIndex % 12) + 1;
      const day = Math.min(
        normalizedRule.day_of_month,
        getDaysInMonth(year, month)
      );
      const candidate = zonedLocalToUtcIso(normalizedRule.timezone, {
        year,
        month,
        day,
        hour: time.hour,
        minute: time.minute,
        second: 0,
      });
      if (Date.parse(candidate) > afterMs) return candidate;
    }
    throw new Error("Unable to compute next monthly schedule occurrence");
  }
  const targetWeekdays =
    normalizedRule.type === "weekly" ? normalizedRule.weekdays : null;
  const searchDays = normalizedRule.type === "weekly" ? 14 : 2;
  for (let offset = 0; offset <= searchDays; offset += 1) {
    const localDate = addLocalDays(afterLocal, offset);
    if (
      targetWeekdays &&
      !targetWeekdays.includes(localWeekdayIndex(localDate))
    ) {
      continue;
    }
    const candidate = zonedLocalToUtcIso(normalizedRule.timezone, {
      ...localDate,
      hour: time.hour,
      minute: time.minute,
      second: 0,
    });
    if (Date.parse(candidate) > afterMs) return candidate;
  }
  throw new Error("Unable to compute next schedule occurrence");
}

export function serializeScheduleRuleForSummary(rule) {
  const normalizedRule = normalizeScheduleRule(rule);
  return {
    ...normalizedRule,
    host_timezone_source: "Intl.DateTimeFormat().resolvedOptions().timeZone",
    catch_up_burst: false,
  };
}

export function formatScheduleRuleTitle(rule) {
  const normalizedRule = normalizeScheduleRule(rule);
  const timezone = normalizedRule.timezone;
  if (normalizedRule.type === "once") {
    const date = new Date(normalizedRule.at);
    const timestamp = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
    return `Once at ${timestamp}`;
  }
  if (normalizedRule.type === "cron") {
    return `Cron ${normalizedRule.expression} ${timezone}`;
  }
  if (normalizedRule.type === "weekly") {
    const weekday =
      normalizedRule.weekdays.length === 1
        ? WEEKDAY_LABELS[normalizedRule.weekdays[0]]
        : normalizedRule.weekdays.map((day) => WEEKDAY_SHORT_LABELS[day]).join(", ");
    return `Every ${weekday} at ${normalizedRule.time} ${timezone}`;
  }
  if (normalizedRule.type === "monthly") {
    return `Monthly on day ${normalizedRule.day_of_month} at ${normalizedRule.time} ${timezone}`;
  }
  return `Daily at ${normalizedRule.time} ${timezone}`;
}
