// P746 (Owner 2026-12-04): Host Preferences "Managed Relay Usage" with the two monthly limits, one line each, and
// the status line. A side's "keeps working" is said only while its own limit is not used up (Verifier V1).
import { formatOysterunBytes } from '../../formatOysterunBytes';

type QuotaBucket = { counted_bytes?: number; limit_bytes?: number; percent_used?: number; state?: string };
type SplitQuota = { state?: string; period_start?: string; oysterun?: QuotaBucket | null; site?: QuotaBucket | null };

const usedUp = (bucket: QuotaBucket | null | undefined) =>
  ['relay_suspended', 'site_suspended'].includes(bucket?.state || '');

function bucketLine(label: string, bucket: QuotaBucket | null | undefined): string {
  if (!bucket || !Number.isFinite(bucket.counted_bytes) || !Number.isFinite(bucket.limit_bytes) || !Number.isFinite(bucket.percent_used)) {
    return '';
  }
  // The same capped percentage as the Usage tab card.
  const percent = Math.min(100, Number(bucket.percent_used));
  const note = usedUp(bucket) ? ' · used up' : bucket.state === 'warning' ? ' · 80% reached' : '';
  return `${label}: ${formatOysterunBytes(bucket.counted_bytes as number)} of ${formatOysterunBytes(bucket.limit_bytes as number)} (${percent.toFixed(1)}%)${note}`;
}

/** The two lines, or [] for a Cloud that reports one limit (the single-line text stays). */
export function managedRelayUsageLines(quota: SplitQuota | null | undefined): string[] {
  if (!quota?.oysterun || !quota?.site) return [];
  return [bucketLine('Oysterun traffic', quota.oysterun), bucketLine('Site traffic', quota.site)].filter(Boolean);
}

export function managedRelayUsageStatus(quota: SplitQuota | null | undefined): string {
  if (!quota?.oysterun || !quota?.site) return '';
  const oysterunOut = usedUp(quota.oysterun) || quota.state === 'relay_suspended';
  const siteOut = usedUp(quota.site);
  if (oysterunOut && siteOut) {
    return 'Oysterun and site traffic are used up: the Dashboard and sites pause through the Relay until next UTC month; Direct keeps working.';
  }
  if (siteOut) return 'Site traffic is used up: sites pause through the Relay until next UTC month; the Dashboard keeps working.';
  if (oysterunOut) {
    return 'Oysterun traffic is used up: the Dashboard pauses through the Relay until next UTC month; sites and Direct keep working.';
  }
  return `Monthly limits for the UTC billing month starting ${quota.period_start}.`;
}
