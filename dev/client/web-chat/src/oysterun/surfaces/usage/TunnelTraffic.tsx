import React, { useEffect, useState } from 'react';

import { OysterunChevron } from '../../OysterunControls';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import {
  getOysterunTrafficLimitHostUrl,
  isOysterunTrafficLimitError,
  OYSTERUN_TRAFFIC_LIMIT_TEXT,
  OYSTERUN_TRAFFIC_LIMIT_TITLE,
} from '../../oysterunTrafficLimit';
import { TrafficLimitIncreaseLine } from '../../TrafficLimitIncreaseLine';
import { formatOysterunBytes } from '../../formatOysterunBytes';
import { oysterunTranslateUserError } from '../../oysterunUserError';

// P594 (Owner 2026-11-16, FINAL design posts/tunnel-usage-tab-design-20261116): the Token Usage page's third tab,
// this Host's tunnel traffic. Left: this quota month (UTC 1st to today) against the 10 GB limit. Right: the last 30
// UTC days, Bootstrap and TURN (counted) with Direct stacked on top (not counted). Read once when the tab opens.
// Host contract: GET /usage/tunnel-traffic (ok / not_managed / daily_unsupported; 503 cloud_unreachable).

type Json = Record<string, any>;
export type TunnelTrafficDay = {
  date: string;
  in_current_month: boolean;
  relay_reported: boolean;
  bootstrap_bytes: number | null;
  turn_bytes: number | null;
  counted_bytes: number | null;
  direct_bytes: number | null;
  // P746 (Owner 2026-12-04): the two limits' parts of the relayed bytes.
  site_bytes: number | null;
  oysterun_bytes: number | null;
};

const BOOT = '#b96335'; // Oysterun traffic
const TURN = '#2f74c0'; // site traffic
const BOOT_OLD = '#e2bfa9';
const TURN_OLD = '#b3c9e4';
const DIR_FILL = '#ddd7d0';
const DIR_LINE = '#a2988e';
const DIR_FILL_OLD = '#efebe6';
const DIR_LINE_OLD = '#d0c9c1';
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const TUNNEL_TRAFFIC_UNSUPPORTED =
  'Tunnel traffic is not available on this Oysterun service yet.';
export const TUNNEL_TRAFFIC_LOAD_ERROR = "Couldn't load tunnel traffic";

const parts = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return { y, m: m - 1, d };
};
const dayLabel = (date: string) => {
  const { m, d } = parts(date);
  return `${MONTHS[m]} ${d}`;
};
const utcTime = (iso: string | null | undefined) => {
  if (!iso) return '';
  const t = new Date(iso);
  if (!Number.isFinite(t.getTime())) return '';
  const hh = String(t.getUTCHours()).padStart(2, '0');
  const mm = String(t.getUTCMinutes()).padStart(2, '0');
  return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}, ${hh}:${mm} UTC`;
};
const utcDate = (iso: string | null | undefined) => {
  if (!iso) return '';
  const t = new Date(iso);
  return Number.isFinite(t.getTime()) ? t.toISOString().slice(0, 10) : '';
};
// "10 GB" for a whole number of GB, else the Host Preferences format.
const limitLabel = (bytes: number) => (bytes % GB === 0 ? `${bytes / GB} GB` : formatOysterunBytes(bytes));
const bytesOf = (value: number | null | undefined) => (value == null ? 0 : Number(value));

function TunnelChart({
  days,
  width,
  selected,
  onSelect,
}: {
  days: TunnelTrafficDay[];
  width: number;
  selected: number;
  onSelect: (index: number) => void;
}) {
  const H = 180;
  const top = 24;
  const base = 160;
  const left = 40;
  const col = (width - left) / Math.max(1, days.length);
  const max = Math.max(
    1,
    ...days.map((day) => bytesOf(day.oysterun_bytes) + bytesOf(day.site_bytes) + bytesOf(day.direct_bytes))
  );
  const nice = max >= GB ? (Math.ceil((max / GB) * 2) / 2) * GB : Math.ceil(max / (100 * MB)) * 100 * MB;
  const k = base - top;
  return (
    <svg
      className="usage-chart"
      viewBox={`0 0 ${width} ${H + 16}`}
      role="img"
      aria-label="Daily tunnel traffic, last 30 days"
      data-oysterun-tunnel-chart="true"
    >
      <defs>
        <pattern id="tt-unreported" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" x2="0" y1="0" y2="6" stroke="currentColor" opacity=".15" strokeWidth="2" />
        </pattern>
        <pattern id="tt-direct" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <rect width="4" height="4" fill={DIR_FILL} />
          <line x1="0" x2="0" y1="0" y2="4" stroke={DIR_LINE} strokeWidth="1.4" />
        </pattern>
        <pattern id="tt-direct-old" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <rect width="4" height="4" fill={DIR_FILL_OLD} />
          <line x1="0" x2="0" y1="0" y2="4" stroke={DIR_LINE_OLD} strokeWidth="1.4" />
        </pattern>
      </defs>
      <text x="0" y={top + 4}>{formatOysterunBytes(nice)}</text>
      <text x="0" y={base}>0</text>
      <line x1={left} x2={width} y1={base} y2={base} stroke="currentColor" opacity=".15" />
      {days.map((day, i) => {
        const X = left + i * col + 1.2;
        const w = col - 2.4;
        const { m, d } = parts(day.date);
        const hd = (bytesOf(day.direct_bytes) / nice) * k;
        const today = i === days.length - 1;
        const boundary = day.in_current_month && d === 1 && i > 0;
        const lx = left + i * col;
        const labelled = (days.length - 1 - i) % 7 === 0;
        return (
          <g key={day.date} data-tt-day={day.date} data-tt-reported={String(day.relay_reported)}>
            {boundary ? (
              <>
                <line x1={lx} x2={lx} y1={top - 14} y2={base + 4} stroke="currentColor" opacity=".45" strokeDasharray="3 3" />
                <text
                  x={lx > width - 40 ? lx - 4 : lx + 4}
                  textAnchor={lx > width - 40 ? 'end' : 'start'}
                  y={top - 4}
                  fontWeight="700"
                >
                  {MONTHS[m]}
                </text>
              </>
            ) : null}
            {!day.relay_reported ? (
              <>
                <rect x={X} y={top} width={w} height={Math.max(0, k - hd)} fill="url(#tt-unreported)" data-tt-part="unreported" />
                <rect x={X} y={base - hd} width={w} height={hd} fill="url(#tt-direct)" rx="1.5" data-tt-part="direct" />
              </>
            ) : (
              (() => {
                const hb = (bytesOf(day.oysterun_bytes) / nice) * k;
                const ht = (bytesOf(day.site_bytes) / nice) * k;
                const current = day.in_current_month;
                return (
                  <>
                    <rect x={X} y={base - hb} width={w} height={hb} fill={current ? BOOT : BOOT_OLD} rx="1.5" data-tt-part="oysterun" />
                    <rect x={X} y={base - hb - ht} width={w} height={ht} fill={current ? TURN : TURN_OLD} rx="1.5" data-tt-part="site" />
                    <rect
                      x={X}
                      y={base - hb - ht - hd}
                      width={w}
                      height={hd}
                      fill={`url(#${current ? 'tt-direct' : 'tt-direct-old'})`}
                      rx="1.5"
                      data-tt-part="direct"
                    />
                  </>
                );
              })()
            )}
            {today ? (
              <rect x={X - 1} y={top} width={w + 2} height={k} fill="none" stroke={BOOT} strokeDasharray="3 3" opacity=".6" />
            ) : null}
            {selected === i ? (
              <rect x={X - 1} y={base + 2} width={w + 2} height={2} fill="currentColor" opacity=".5" />
            ) : null}
            {labelled ? (
              <>
                <line x1={X + w / 2} x2={X + w / 2} y1={base} y2={base + 4} stroke="currentColor" opacity=".3" />
                <text x={X + w / 2} y={H + 4} textAnchor={i === days.length - 1 ? 'end' : i < 2 ? 'start' : 'middle'}>
                  {dayLabel(day.date)}
                </text>
              </>
            ) : null}
            <rect
              x={X}
              y={top}
              width={w}
              height={k + 6}
              fill="transparent"
              style={{ cursor: 'pointer' }}
              onClick={() => onSelect(i)}
              data-tt-hit={day.date}
            >
              <title>{dayLabel(day.date)}</title>
            </rect>
          </g>
        );
      })}
    </svg>
  );
}

function DayDetail({ day, isToday, limit }: { day: TunnelTrafficDay; isToday: boolean; limit: string }) {
  const { m } = parts(day.date);
  return (
    <div className="tt-detail usage-muted" data-oysterun-tunnel-day-detail={day.date}>
      <b>
        {dayLabel(day.date)}
        {isToday ? ' (today, so far)' : ''}
      </b>
      {day.in_current_month ? null : (
        <>
          {' · '}
          <i>{MONTHS[m]}, not in this month&apos;s limits</i>
        </>
      )}
      <br />
      {day.relay_reported ? (
        <>
          <span style={{ color: TURN }}>■</span> Site {formatOysterunBytes(bytesOf(day.site_bytes))} ·{' '}
          <span style={{ color: BOOT }}>■</span> Oysterun {formatOysterunBytes(bytesOf(day.oysterun_bytes))}
        </>
      ) : (
        <>
          Relayed: <i>not reported yet</i>
        </>
      )}
      <br />
      <i className="tt-dir-swatch" />
      Direct (not counted):{' '}
      {day.direct_bytes == null ? <i>not reported yet</i> : <b>{formatOysterunBytes(day.direct_bytes)}</b>}
    </div>
  );
}

function DailyList({ days }: { days: TunnelTrafficDay[] }) {
  const rows = days.slice().reverse();
  let lastMonth = -1;
  return (
    <table className="tt-list" data-oysterun-tunnel-daily-list="true">
      <thead>
        <tr>
          <th>Day (UTC)</th>
          <th>Site</th>
          <th>Oysterun</th>
          <th className="tt-dir">Direct</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((day, index) => {
          const { m } = parts(day.date);
          const header =
            m !== lastMonth ? (
              <tr key={`${day.date}-month`} className="tt-month">
                <td colSpan={4}>
                  {MONTH_NAMES[m]}
                  {day.in_current_month ? ' · counts toward this month' : ' · previous month'}
                </td>
              </tr>
            ) : null;
          lastMonth = m;
          const direct = day.direct_bytes == null ? '—' : formatOysterunBytes(day.direct_bytes);
          return (
            <React.Fragment key={day.date}>
              {header}
              {day.relay_reported ? (
                <tr className={`${index === 0 ? 'today' : ''}${day.in_current_month ? '' : ' previous'}`.trim() || undefined}>
                  <td>{dayLabel(day.date)}</td>
                  <td>{formatOysterunBytes(bytesOf(day.site_bytes))}</td>
                  <td>{formatOysterunBytes(bytesOf(day.oysterun_bytes))}</td>
                  <td className="tt-dir">{direct}</td>
                </tr>
              ) : (
                <tr className="gap">
                  <td>{dayLabel(day.date)}</td>
                  <td colSpan={2}>Relay not reported yet</td>
                  <td className="tt-dir">{direct}</td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

// The day the month's counted bytes reached the limit, when every month day up to it is reported.
type Bucket = { counted_bytes: number; limit_bytes: number; percent: number; state: string };
// P746 (Owner 2026-12-04, design agreed 2026-12-05): site and Oysterun traffic, each with its own limit. A Cloud
// before P746 reports only the Oysterun limit; then only that card shows.
const BUCKETS = [
  { key: 'site', title: 'Site traffic', what: 'your sites', color: TURN },
  { key: 'oysterun', title: 'Oysterun traffic', what: 'Dashboard, chat and Scheduler', color: BOOT },
] as const;
const pctOf = (bucket: Bucket) => Math.min(100, Math.round(Number(bucket.percent) || 0));

// Verifier V1: a side "keeps working" only while its own limit is not used up.
function BucketNotice({ kind, bucket, otherUsedUp, resets }: { kind: 'site' | 'oysterun'; bucket: Bucket; otherUsedUp: boolean; resets: string }) {
  const limit = limitLabel(Number(bucket.limit_bytes) || 10 * GB);
  const site = kind === 'site';
  const others = site
    ? otherUsedUp ? '' : ' The Dashboard keeps working.'
    : otherUsedUp ? ' Direct connections keep working.' : ' Sites and direct connections keep working.';
  if (bucket.state === 'warning') {
    return (
      <div className="tt-notice warn" role="status" data-tt-bucket-notice={kind}>
        <strong>{pctOf(bucket)}% of this month&apos;s {site ? 'site' : 'Oysterun'} traffic is used</strong>
        {site
          ? `At ${limit}, sites on this Host stop opening through the Relay until ${resets} (UTC).${others}`
          : `At ${limit}, the Dashboard, chat and Scheduler pause through the Relay until ${resets} (UTC).${others}`}
      </div>
    );
  }
  if (bucket.state === 'exhausted') {
    return (
      <div className="tt-notice over" role="status" data-tt-bucket-notice={kind}>
        <strong>This month&apos;s {site ? 'site' : 'Oysterun'} traffic is used up</strong>
        {site
          ? `Sites on this Host are paused through the Relay.${others} Sites resume ${resets} (UTC).`
          : `The Dashboard, chat and Scheduler are paused through the Relay.${others} Relay access resumes ${resets} (UTC).`}
      </div>
    );
  }
  return null;
}

function TunnelTrafficView({ data, narrow }: { data: Json; narrow: boolean }) {
  const days: TunnelTrafficDay[] = Array.isArray(data.days) ? data.days : [];
  const month: Json = data.month || {};
  const [selected, setSelected] = useState(days.length - 1);
  const [listOpen, setListOpen] = useState(false);
  const limitBytes = Number(month.oysterun?.limit_bytes) || 10 * GB;
  const limit = limitLabel(limitBytes);
  const periodStart = String(month.period_start || data.today || '');
  const start = periodStart ? dayLabel(periodStart) : '';
  const period = periodStart && periodStart === data.today ? `${start} (today, UTC)` : `${start} – today (UTC)`;
  const resetDate = utcDate(month.resets_at);
  const resets = resetDate ? dayLabel(resetDate) : '';
  const reported = utcTime(data.reported_through);
  const reportedDate = utcDate(data.reported_through);
  const available = String(data.daily_available_from || '');
  const gap = Boolean(reportedDate) && days.some(
    (day) => !day.relay_reported && day.date > reportedDate && (!available || day.date >= available)
  );
  const anyUnreported = days.some((day) => !day.relay_reported);
  const empty =
    days.length > 0 &&
    days.every((day) => day.relay_reported && bytesOf(day.site_bytes) + bytesOf(day.oysterun_bytes) === 0 && bytesOf(day.direct_bytes) === 0);
  const previous = days.find((day) => !day.in_current_month);
  const width = narrow ? 330 : 600;
  return (
    <div data-oysterun-tunnel-traffic="ok">
      <div className="usage-range-caption">
        Days in UTC · Last reported by Oysterun Relay: {reported || 'not yet'}
      </div>
      <div style={{ height: 12 }} />
      {gap ? (
        <div className="tt-notice gap" role="status">
          <strong>Relayed traffic after {reported} has not been reported yet</strong>
          On those days the relay part is missing (faint stripes), not zero. This month&apos;s totals will be higher once
          the report arrives. Direct traffic is reported by this Host and is still shown.
        </div>
      ) : null}
      {BUCKETS.map((b) =>
        month[b.key] ? (
          <BucketNotice
            key={b.key}
            kind={b.key}
            bucket={month[b.key]}
            otherUsedUp={month[b.key === 'site' ? 'oysterun' : 'site']?.state === 'exhausted'}
            resets={resets}
          />
        ) : null
      )}
      <div className="tt-grid">
        <div>
          {BUCKETS.filter((b) => month[b.key]).map((b) => {
            const bucket: Bucket = month[b.key];
            const pct = pctOf(bucket);
            const counted = bytesOf(bucket.counted_bytes);
            const meterColor = bucket.state === 'exhausted' || pct >= 100 ? '#a13c31' : bucket.state === 'warning' || pct >= 80 ? '#c27a1c' : b.color;
            return (
              <section className="usage-panel" data-oysterun-tunnel-month={b.key} key={b.key} style={{ marginBottom: 12 }}>
                <h3>
                  <i className="usage-swatch" style={{ background: b.color, marginRight: 6 }} />
                  {b.title}
                </h3>
                <div className="usage-muted">{period} · {b.what}</div>
                <div className="usage-total">
                  {formatOysterunBytes(counted)} <small>of {limitLabel(Number(bucket.limit_bytes) || 10 * GB)}</small>
                </div>
                <div className="usage-track" role="progressbar" aria-label={`This month's ${b.title.toLowerCase()}`}
                  aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <i style={{ width: `${Math.max(pct, counted > 0 ? 1 : 0)}%`, background: meterColor }} />
                </div>
                <div className="tt-meta usage-muted">
                  <span>{pct}% used</span>
                  <span>Resets {resets} (UTC)</span>
                </div>
                {pct >= 80 || bucket.state === 'warning' || bucket.state === 'exhausted' ? (
                  <TrafficLimitIncreaseLine
                    className="usage-muted"
                    bucket={b.key}
                    hostUrl={typeof month.managed_hostname === 'string' ? month.managed_hostname : undefined}
                    hostId={typeof month.host_id === 'string' ? month.host_id : undefined}
                    countedBytes={counted}
                    limitBytes={Number(bucket.limit_bytes) || 10 * GB}
                  />
                ) : null}
              </section>
            );
          })}
          <section className="usage-panel">
            <div className="tt-meta tt-direct-total">
              <span>
                <i className="tt-dir-swatch" />
                Direct (not counted)
              </span>
              <b>{formatOysterunBytes(bytesOf(month.direct_bytes))}</b>
            </div>
            <p className="usage-muted tt-explain">
              Each limit counts what the Oysterun Relay sends for this Host. Using up one limit pauses only that side.
              Direct peer-to-peer traffic is shown for reference only.
            </p>
          </section>
        </div>
        <section className="usage-panel" data-oysterun-tunnel-days="true">
          <h3>Last 30 days</h3>
          {empty ? (
            <div className="usage-empty">
              <strong>No tunnel traffic in the last 30 days</strong>
              No device connected to this Host through its Oysterun Managed address.
            </div>
          ) : (
            <>
              <div className="usage-legend">
                <span>
                  <i className="usage-swatch" style={{ background: TURN }} />
                  Site traffic
                </span>
                <span>
                  <i className="usage-swatch" style={{ background: BOOT }} />
                  Oysterun traffic
                </span>
                <span>
                  <i className="tt-dir-swatch" />
                  Direct – not counted
                </span>
                {anyUnreported ? (
                  <span>
                    <i className="tt-legend-hatch" />
                    Not reported yet
                  </span>
                ) : null}
              </div>
              {previous ? (
                <div className="usage-muted tt-previous-note">
                  <i className="usage-swatch" style={{ background: BOOT_OLD }} />
                  <i className="usage-swatch" style={{ background: TURN_OLD, marginLeft: -6 }} />
                  Bars before {start} belong to {MONTH_NAMES[parts(previous.date).m]} and do not count toward this
                  month&apos;s limits.
                </div>
              ) : null}
              <TunnelChart days={days} width={width} selected={selected} onSelect={setSelected} />
              {days[selected] ? (
                <DayDetail day={days[selected]} isToday={selected === days.length - 1} limit={limit} />
              ) : null}
              <button
                type="button"
                className="tt-toggle"
                aria-expanded={listOpen}
                onClick={() => setListOpen((open) => !open)}
              >
                <OysterunChevron variant="inline" size={16} expanded={listOpen} />
                <span>Daily list</span>
              </button>
              {listOpen ? <DailyList days={days} /> : null}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

const narrowNow = () => typeof window !== 'undefined' && window.innerWidth < 800;

export function TunnelTraffic() {
  const [result, setResult] = useState<{
    data?: Json;
    error?: boolean;
    errorMessage?: string;
    trafficLimit?: boolean;
  } | null>(null);
  const [narrow, setNarrow] = useState(narrowNow);
  useEffect(() => {
    const onResize = () => setNarrow(narrowNow());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    let active = true;
    requestOysterunSessionSurface<Json>('/usage/tunnel-traffic', { method: 'GET' })
      .then((data) => {
        if (active) setResult({ data });
      })
      .catch((reason) => {
        if (active) {
          setResult({
            error: true,
            errorMessage: oysterunTranslateUserError(reason, { isUpload: false }),
            trafficLimit: isOysterunTrafficLimitError(reason),
          });
        }
      });
    return () => {
      active = false;
    };
  }, []);
  if (!result) return <p className="usage-muted">Loading…</p>;
  // P781: the Relay refused this read because the Oysterun traffic is used up; say so, not "Couldn't load".
  if (result.trafficLimit) {
    return (
      <div className="tt-notice over" role="alert" data-oysterun-tunnel-traffic="oysterun_traffic_limit">
        <strong>{OYSTERUN_TRAFFIC_LIMIT_TITLE}</strong>
        {OYSTERUN_TRAFFIC_LIMIT_TEXT}
        <TrafficLimitIncreaseLine bucket="oysterun" hostUrl={getOysterunTrafficLimitHostUrl()} />
      </div>
    );
  }
  const status = result.data?.status;
  if (result.error || !['ok', 'not_managed', 'daily_unsupported'].includes(status)) {
    return (
      <div className="tt-notice over" role="alert" data-oysterun-tunnel-traffic="error">
        <strong>{result.errorMessage || TUNNEL_TRAFFIC_LOAD_ERROR}</strong>
      </div>
    );
  }
  if (status === 'not_managed') {
    return (
      <section className="usage-panel" data-oysterun-tunnel-traffic="not_managed">
        <div className="usage-empty">
          <strong>This Host does not use Oysterun Managed Connectivity</strong>
          Tunnel traffic is only counted for Hosts reached through an Oysterun Managed address.
        </div>
      </section>
    );
  }
  if (status === 'daily_unsupported') {
    return (
      <p className="usage-muted" data-oysterun-tunnel-traffic="daily_unsupported">
        {TUNNEL_TRAFFIC_UNSUPPORTED}
      </p>
    );
  }
  return <TunnelTrafficView data={result.data as Json} narrow={narrow} />;
}
