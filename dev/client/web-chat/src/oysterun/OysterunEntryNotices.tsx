import React, { createContext, ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { requestOysterunSessionSurface } from './OysterunHostClient';
import { formatOysterunBytes } from './formatOysterunBytes';
import { showOysterunShellNotice } from './OysterunShellNotice';
import { TrafficLimitIncreaseLine } from './TrafficLimitIncreaseLine';

// P746 (Owner 2026-12-04): one notice per traffic limit (Oysterun first, then site), each claimed once a month.
// P787 (Owner 2026-12-08 A + Q3=A): include mailto increase-request line; still claimed at most once a month per limit.
type RelayNotice = {
  bucket: 'site' | 'oysterun';
  counted_bytes: number;
  limit_bytes: number;
  resets_at: string;
  managed_hostname?: string | null;
  host_id?: string | null;
};
type EntryNoticeState = { claim?: Promise<RelayNotice[] | null> };
const EntryNoticeContext = createContext<EntryNoticeState | null>(null);

export function OysterunEntryNoticeProvider({ children }: { children: ReactNode }) {
  const state = useRef<EntryNoticeState>({});
  return <EntryNoticeContext.Provider value={state.current}>{children}</EntryNoticeContext.Provider>;
}

// One shell notice per limit and month (the claim is once a month per limit).
const noticeKey = (notice: RelayNotice) => `relay-quota-80:${notice.bucket}:${notice.resets_at}`;

// P781 O1: the same day and zone as the Usage cards ("Resets Jan 1 (UTC)"); the month resets at 00:00 UTC.
const utcResetDay = (iso: string) => {
  const t = new Date(iso);
  return Number.isFinite(t.getTime()) ? t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
};

// Mounted only inside a ready Chat or the resolved empty-session screen.
// Subsequent entry prompts may render as children after the quota notice closes.
export function OysterunEntryNotices({ children }: { children?: ReactNode }) {
  const entry = useContext(EntryNoticeContext);
  const [notices, setNotices] = useState<RelayNotice[] | null | undefined>(undefined);
  useEffect(() => {
    if (!entry) return undefined;
    let mounted = true;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      entry.claim ??= requestOysterunSessionSurface<{
        notices: RelayNotice[];
        host_id?: string | null;
        managed_hostname?: string | null;
      }>(
        '/connectivity/relay-quota-notice/claim', { method: 'POST' }
      ).then((response) => (
        response.notices?.length
          ? response.notices.map((notice) => ({
            ...notice,
            host_id: notice.host_id ?? response.host_id ?? null,
            managed_hostname: notice.managed_hostname ?? response.managed_hostname ?? null,
          }))
          : null
      )).catch(() => null);
      void entry.claim.then((result) => { if (mounted) setNotices(result); });
    };
    const visibilityChanged = async () => {
      if (document.visibilityState !== 'visible') return;
      // Preserve an outstanding notice across background/foreground; refresh a prior quiet check.
      const previous = entry.claim;
      if (previous && !(await previous) && entry.claim === previous) entry.claim = undefined;
      if (mounted) check();
    };
    check();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => { mounted = false; document.removeEventListener('visibilitychange', visibilityChanged); };
  }, [entry]);

  // Owner walk case 9 (2026-12-08, decision A): the two 80% notices are top-of-screen notices like "Host restarted",
  // Oysterun first then site; not a centre dialog. Owner 2026-12-08: no "Got it" button; the notice's × closes it
  // (a top reminder stays until ×, AGENTS.md Notice Style). Text and the once-a-month claim are
  // unchanged. Other entry prompts (children) still wait until both are closed.
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => {
    if (!notices) return;
    let remaining = notices;
    const close = (key: string) => {
      remaining = remaining.filter((notice) => noticeKey(notice) !== key);
      const next = remaining.length ? remaining : null;
      if (entry) entry.claim = Promise.resolve(next);
      if (!next && mounted.current) setNotices(null);
    };
    // Oysterun first, then site (P746 order), whatever order the Host lists them in.
    const ordered = [...notices].sort((a, b) => Number(a.bucket === 'site') - Number(b.bucket === 'site'));
    for (const notice of ordered) {
      const key = noticeKey(notice);
      const site = notice.bucket === 'site';
      showOysterunShellNotice(
        <span className="oysterun-relay-quota-notice" data-testid={`oysterun-relay-quota-notice-${notice.bucket}`}>
          <strong>{site ? 'Site traffic reached 80%' : 'Oysterun traffic reached 80%'}</strong>
          <span style={{ display: 'block' }}>
            {site
              ? `Sites on this Host have used ${formatOysterunBytes(notice.counted_bytes)} of their ${formatOysterunBytes(notice.limit_bytes)} monthly traffic allowance.`
              : `This Host has used ${formatOysterunBytes(notice.counted_bytes)} of its ${formatOysterunBytes(notice.limit_bytes)} monthly Oysterun traffic allowance.`}
          </span>
          <span style={{ display: 'block' }}>Resets {utcResetDay(notice.resets_at)} (UTC).</span>
          <TrafficLimitIncreaseLine
            bucket={notice.bucket}
            hostUrl={notice.managed_hostname}
            hostId={notice.host_id}
            countedBytes={notice.counted_bytes}
            limitBytes={notice.limit_bytes}
          />
        </span>,
        {
          persistent: true,
          dedupeKey: key,
          suppressAfterDismiss: true,
          keepUntilDismissed: true,
          onDismiss: () => close(key),
        }
      );
    }
  }, [notices, entry]);

  return notices === null ? <>{children}</> : null;
}
