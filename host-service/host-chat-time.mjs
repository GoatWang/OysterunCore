// P570: a time in a chat message the Host writes. The Host does not know the reader's browser time zone, so the time
// is shown in the Host's time zone (P031, as schedules run) and the zone is named. The format is the Loop page's (P562):
// short month, day, hour and minute.
import { getHostSystemTimezone } from "./scheduler-rule-model.mjs";

export function formatHostChatTime(value, { timezone = getHostSystemTimezone() } = {}) {
  const date = new Date(value);
  if (typeof value !== "string" || !value.trim() || !Number.isFinite(date.getTime())) {
    throw new Error(`Host chat time must be an ISO date/time, got ${JSON.stringify(value)}`);
  }
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return `${text} (${timezone})`;
}
