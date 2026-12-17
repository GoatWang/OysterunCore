// Calendar arithmetic intentionally uses the Host's local zone (including DST).
export const PROVIDER_MODEL_REFRESH_SCHEDULING_AUTHORITY = "host_local_daily_0900";
export function nextProviderModelRefreshTime(nowMs) {
  const next = new Date(nowMs);
  next.setHours(9, 0, 0, 0);
  if (next.getTime() <= nowMs) next.setDate(next.getDate() + 1);
  return next.getTime();
}
export function providerModelRefreshZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
