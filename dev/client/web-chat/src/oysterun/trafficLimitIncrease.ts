import { formatOysterunBytes } from './formatOysterunBytes';

// P787 (Owner 2026-12-08 A): email address and prefilled mailto: link for requesting a per-Host traffic limit increase.
export const TRAFFIC_LIMIT_INCREASE_EMAIL = 'jeremy@oysterun.com';

const PERMANENT_HOST_RE = /^h-[a-z2-7]{16}\.tunnel\.oysterun\.com$/i;
const SAFE_HOSTNAME_RE = /^(?:h-[a-z2-7]{16}|[a-z][a-z0-9-]{1,30}[a-z0-9])\.tunnel\.oysterun\.com$/i;

/**
 * Normalizes a managed Host hostname or URL into a clean https://<hostname> string
 * with no path, query string, hash, credentials, or tokens.
 */
export function normalizeManagedHostUrl(raw?: string | null): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  let hostname = '';
  if (/^https?:\/\//i.test(value)) {
    try {
      hostname = new URL(value).hostname.toLowerCase();
    } catch {
      return '';
    }
  } else {
    hostname = value.split('/')[0].split(':')[0].toLowerCase();
  }
  hostname = hostname.replace(/--sites\.tunnel\.oysterun\.com$/, '.tunnel.oysterun.com');
  if (!SAFE_HOSTNAME_RE.test(hostname)) return '';
  return `https://${hostname}`;
}

export function fallbackHostUrlFromWindow(): string {
  if (typeof window === 'undefined' || !window.location?.hostname) return '';
  const host = window.location.hostname.toLowerCase().replace(/--sites\.tunnel\.oysterun\.com$/, '.tunnel.oysterun.com');
  if (PERMANENT_HOST_RE.test(host)) return `https://${host}`;
  return '';
}

export type TrafficLimitIncreaseParams = {
  bucket: 'site' | 'oysterun';
  hostUrl?: string | null;
  hostId?: string | null;
  countedBytes?: number | null;
  limitBytes?: number | null;
};

/**
 * Builds a safe mailto: link for requesting a traffic limit increase.
 * Never includes tokens, passwords, cookies, query strings, or private data.
 */
export function buildTrafficLimitIncreaseMailto(params: TrafficLimitIncreaseParams): string {
  const bucketLabel = params.bucket === 'site' ? 'Site traffic' : 'Oysterun traffic';
  const cleanHostUrl = normalizeManagedHostUrl(params.hostUrl) || fallbackHostUrlFromWindow();
  const cleanHostId = String(params.hostId || '').trim();
  const hostLine = cleanHostUrl
    ? `Host: ${cleanHostUrl}`
    : cleanHostId && /^[0-9a-f-]{8,64}$/i.test(cleanHostId)
      ? `Host ID: ${cleanHostId}`
      : '';
  const lines: string[] = [];
  if (hostLine) lines.push(hostLine);
  lines.push(`Traffic: ${bucketLabel}`);
  if (
    typeof params.countedBytes === 'number' &&
    Number.isFinite(params.countedBytes) &&
    params.countedBytes >= 0 &&
    typeof params.limitBytes === 'number' &&
    Number.isFinite(params.limitBytes) &&
    params.limitBytes > 0
  ) {
    lines.push(`This month: ${formatOysterunBytes(params.countedBytes)} of ${formatOysterunBytes(params.limitBytes)}`);
  }
  lines.push('Reason: ');
  const subject = `Request traffic limit increase (${bucketLabel})`;
  const body = lines.join('\n');
  return `mailto:${TRAFFIC_LIMIT_INCREASE_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
