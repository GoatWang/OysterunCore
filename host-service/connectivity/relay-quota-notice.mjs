// The dashboard claim is shared by every reader of this Host, including after restart.
// P746 (Owner 2026-12-04): site traffic and Oysterun traffic have their own monthly limits and their own 80%
// notice, each claimed once a month; Oysterun first, then site. A row of the single-limit table (before P746) is
// the Oysterun notice of that month (Owner Q-B1 B: usage before the switch is Oysterun traffic).
const NOTICE_STATES = { oysterun: ["warning", "relay_suspended"], site: ["warning", "site_suspended"] };

function quotaBuckets(quota) {
  const oysterun = quota.oysterun || {
    state: quota.state, counted_bytes: quota.relay_egress_bytes, limit_bytes: quota.monthly_limit_bytes,
  };
  return [["oysterun", oysterun], ...(quota.site ? [["site", quota.site]] : [])];
}

export function claimRelayQuotaNotices(db, quota, now = new Date()) {
  if (!quota) return [];
  const period = now.toISOString().slice(0, 7) + "-01";
  if (quota.period_start !== period) return [];
  db.exec(`CREATE TABLE IF NOT EXISTS relay_quota_notice (
    host_id TEXT NOT NULL, period_start TEXT NOT NULL, PRIMARY KEY (host_id, period_start)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS relay_quota_notice_bucket (
    host_id TEXT NOT NULL, period_start TEXT NOT NULL, bucket TEXT NOT NULL, PRIMARY KEY (host_id, period_start, bucket)
  )`);
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const legacyClaimed = Boolean(db.prepare(
    "SELECT 1 FROM relay_quota_notice WHERE host_id = ? AND period_start = ?"
  ).get(quota.host_id, period));
  const notices = [];
  for (const [bucket, values] of quotaBuckets(quota)) {
    if (!values || !NOTICE_STATES[bucket].includes(values.state)) continue;
    if (bucket === "oysterun" && legacyClaimed) continue;
    const claimed = db.prepare(
      "INSERT OR IGNORE INTO relay_quota_notice_bucket(host_id, period_start, bucket) VALUES (?, ?, ?)"
    ).run(quota.host_id, period, bucket);
    if (!claimed.changes) continue;
    notices.push({
      bucket,
      counted_bytes: values.counted_bytes,
      limit_bytes: values.limit_bytes,
      resets_at: reset.toISOString(),
      ...(quota.managed_hostname ? { managed_hostname: quota.managed_hostname } : {}),
    });
  }
  return notices;
}
