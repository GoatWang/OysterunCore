// P594: the Token Usage page's Tunnel Traffic tab. The Host asks Cloud for its own daily
// tunnel usage over the last 30 UTC days and shapes it for the web tab
// (GET /usage/tunnel-traffic). Days are UTC, the same clock as the monthly quota.

export const TUNNEL_TRAFFIC_DAYS = 30;
const DAY_MS = 86_400_000;

function utcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function nextMonthStart(today) {
  const [year, month] = today.split("-").map(Number);
  return new Date(Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1)).toISOString().replace(".000Z", "Z");
}

// P746: each limit as the Usage tab shows it; a used-up limit is "exhausted".
function bucketFromQuota(bucket) {
  if (!bucket) return null;
  return {
    counted_bytes: bucket.counted_bytes,
    limit_bytes: bucket.limit_bytes,
    percent: bucket.percent_used,
    state: ["relay_suspended", "site_suspended"].includes(bucket.state) ? "exhausted" : bucket.state,
  };
}

function monthFromQuota(quota, today, directBytes) {
  return {
    // P746 (Owner 2026-12-04): Oysterun and site traffic have their own limits. A Cloud before P746 has one
    // limit, which is the Oysterun limit; it has no site limit (null).
    oysterun: bucketFromQuota(quota.oysterun || {
      counted_bytes: quota.relay_egress_bytes, limit_bytes: quota.monthly_limit_bytes,
      percent_used: quota.percent_used, state: quota.state,
    }),
    site: bucketFromQuota(quota.site),
    period_start: quota.period_start,
    counted_bytes: quota.relay_egress_bytes,
    limit_bytes: quota.monthly_limit_bytes,
    percent: quota.percent_used,
    state: quota.state,
    resets_at: nextMonthStart(today),
    direct_bytes: directBytes,
    ...(quota.host_id ? { host_id: quota.host_id } : {}),
    ...(quota.managed_hostname ? { managed_hostname: quota.managed_hostname } : {}),
  };
}

export function buildTunnelTraffic({ daily, nowMs }) {
  const today = utcDate(nowMs);
  const from = utcDate(nowMs - (TUNNEL_TRAFFIC_DAYS - 1) * DAY_MS);
  const rows = new Map((daily.days || []).map((row) => [row.usage_date, row]));
  const availableFrom = daily.daily_available_from || null;
  const reportedDay = daily.reported_through ? String(daily.reported_through).slice(0, 10) : null;
  const days = [];
  for (let index = 0; index < TUNNEL_TRAFFIC_DAYS; index += 1) {
    const date = utcDate(nowMs - (TUNNEL_TRAFFIC_DAYS - 1 - index) * DAY_MS);
    const row = rows.get(date);
    const hasDaily = Boolean(availableFrom) && date >= availableFrom;
    // The Relay part is known only for days Cloud keeps daily and the Relay has reported;
    // otherwise it is null (the tab hatches it "Not reported yet"), never 0.
    const relayReported = hasDaily && Boolean(reportedDay) && date <= reportedDay;
    const bootstrap = relayReported ? (row?.bootstrap_egress_bytes ?? 0) : null;
    const turn = relayReported ? (row?.turn_egress_bytes ?? 0) : null;
    // P746: the site part of the relayed web bytes; the rest and TURN are Oysterun traffic.
    const site = relayReported ? (row?.site_egress_bytes ?? 0) : null;
    days.push({
      date,
      in_current_month: date.slice(0, 7) === today.slice(0, 7),
      relay_reported: relayReported,
      bootstrap_bytes: bootstrap,
      turn_bytes: turn,
      counted_bytes: relayReported ? bootstrap + turn : null,
      site_bytes: site,
      oysterun_bytes: relayReported ? bootstrap - site + turn : null,
      // Direct is reported by the Host itself; known from the first daily day on.
      direct_bytes: hasDaily ? (row?.direct_ingress_bytes ?? 0) + (row?.direct_egress_bytes ?? 0) : null,
    });
  }
  return {
    status: "ok",
    generated_at: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
    timezone: "UTC",
    today,
    range: { from, to: today },
    month: monthFromQuota(daily.quota, today, daily.month_direct_bytes ?? 0),
    reported_through: daily.reported_through || null,
    daily_available_from: availableFrom,
    days,
  };
}

/**
 * Reads this Host's tunnel traffic through its Cloud client. `cloudJson(path, { method })`
 * throws on a failed request with `error.status` and Cloud's code in `error.code`; any
 * failure other than the two handled here is left to the caller (503 cloud_unreachable).
 */
export async function readTunnelTraffic({ managed, cloudJson, nowMs = Date.now() }) {
  if (!managed) return { status: "not_managed" };
  const today = utcDate(nowMs);
  const from = utcDate(nowMs - (TUNNEL_TRAFFIC_DAYS - 1) * DAY_MS);
  let daily;
  try {
    daily = await cloudJson(
      `/api/connectivity/host/usage/daily?${new URLSearchParams({ from, to: today })}`,
      { method: "GET" }
    );
  } catch (error) {
    if (error?.status === 404 && error.code === "connectivity_route_not_found") {
      return { status: "not_managed" };
    }
    if (error?.status === 404) {
      // A Cloud without the daily endpoint (released before P594): month only (Owner Q-B: A).
      const quota = await cloudJson("/api/connectivity/host/quota", { method: "GET" });
      return { status: "daily_unsupported", timezone: "UTC", today, month: monthFromQuota(quota, today, null) };
    }
    throw error;
  }
  return buildTunnelTraffic({ daily, nowMs });
}
