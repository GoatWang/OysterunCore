// P573 (Owner 2026-11-15; P031, P570): Loop and Scheduler times on screen are shown in the Host's time zone, the
// zone schedules run in, with the zone named, also when the browser is in another zone. Same format as the Host's
// own chat text (host-service/host-chat-time.mjs): short month, day, hour and minute.

/** beta.32 HOST_SYSTEM_TIMEZONE: the Host injects its system time zone into the page. */
export function readOysterunHostTimezone(): string {
  const script = document.getElementById('host-system-timezone-json');
  if (!script) throw new Error('Missing host system timezone payload');
  const parsed = JSON.parse(script.textContent || '');
  if (typeof parsed !== 'string' || !parsed.trim()) {
    throw new Error('Invalid host system timezone payload');
  }
  return parsed.trim();
}

/** A stored time as "Nov 15, 09:00 PM (Asia/Taipei)"; '--' when there is none or it cannot be read. */
export function formatOysterunHostTime(value: unknown, timezone?: string): string {
  if (!value) return '--';
  const date = new Date(String(value));
  if (!Number.isFinite(date.getTime())) return '--';
  const zone = timezone ?? readOysterunHostTimezone();
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
  return `${text} (${zone})`;
}
