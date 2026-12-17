import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { OysterunChevron } from '../../OysterunControls';
import { recordOysterunHostTelemetryFeature, requestOysterunSessionSurface } from '../../OysterunHostClient';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { isOysterunTrafficLimitError } from '../../oysterunTrafficLimit';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { OysterunTrafficLimitCard } from './OysterunTrafficLimitCard';
import { SharedHostFrame } from '../shared/SharedHostFrame';
import { TunnelTraffic } from './TunnelTraffic';
import { MachineStats } from './MachineStats';

type Json = Record<string, any>;
type UsageTab = 'limit' | 'stats' | 'tunnel' | 'machine';
type Range = 'today' | 'week' | 'month' | 'year';
type Interval = 'hour' | 'day' | 'week' | 'month';
type Group = 'work' | 'folder';
const PROVIDERS = [
  { id: 'claude', name: 'Claude', color: '#b96335' },
  { id: 'codex', name: 'Codex', color: '#2f74c0' },
  { id: 'xai', name: 'Grok', color: '#2b9069' },
  { id: 'agy', name: 'Antigravity', color: '#8a5cc7' },
  { id: 'opencode', name: 'OpenCode', color: '#3f7f6e' },
] as const;
type UsageProvider = (typeof PROVIDERS)[number];
type ProviderInstallationResponse = {
  id?: string;
  installation?: { state?: 'installed' | 'not_installed' | 'update_required'; reason?: string | null } | null;
  command_available?: boolean;
};
const OTHER_MODEL_COLOR = '#a39888';
// P806: single concise failure copy when GET /providers?view=installation fails overall.
export const USAGE_PROVIDER_CHECK_FAILURE =
  'Could not check providers. Reopen this page to check again.';
export const USAGE_PROVIDER_CHECK_NOTICE_KEY = 'usage:provider-check-error';
const TRANSIENT_PROVIDER_CHECK_RETRY_DELAY_MS = 600;

export function isTransientProviderCheckError(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const err = reason as { name?: unknown; message?: unknown; code?: unknown; status?: unknown };
  const status = typeof err.status === 'number' ? err.status : 0;
  if (status >= 400) return false;
  const name = typeof err.name === 'string' ? err.name : '';
  const message = typeof err.message === 'string' ? err.message : '';
  const code = typeof err.code === 'string' ? err.code : '';
  if (name === 'AbortError' || name === 'ConnectionError' || name === 'TypeError') return true;
  if (code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'ERR_NETWORK') return true;
  return /AbortError|ConnectionError|Failed to fetch|NetworkError|Load failed|network error|connection (closed|reset|lost|interrupted|aborted)|aborted/i.test(
    `${name} ${message}`
  );
}
const MODEL_COLOR_ORDER = [
  '#b96335',
  '#2f74c0',
  '#eda100',
  '#2b9069',
  '#e87ba4',
  '#6250d6',
  OTHER_MODEL_COLOR,
];
const INTERVALS: Record<Range, Interval[]> = {
  today: ['hour'],
  week: ['day'],
  month: ['day', 'week'],
  year: ['day', 'week', 'month'],
};
const REASONS: Record<string, string> = {
  api_key_login: 'API-key logins have no plan limit.',
  plan_limits_unavailable_for_login: 'Plan limits are unavailable for this login.',
  provider_did_not_report_limits: 'This provider did not report plan usage.',
  provider_unavailable: 'Provider is unavailable on this Host.',
  provider_timeout: 'Provider quota read timed out.',
  provider_method_unsupported: 'This provider version does not support quota reads.',
  authentication_required: 'Provider authentication is required.',
  provider_rate_limited: 'Provider quota reads are temporarily rate-limited.',
  team_login_unsupported: 'This provider does not support Team quota reads.',
  provider_query_failed: 'The provider quota read failed.',
  api_key_login_or_subscription_required: 'A subscription login is required.',
};
// P668: a failed read names its cause (the Host's short error code); the card still refreshes by itself.
const FAILURE_CODES: Record<string, string> = {
  model_discovery_guardian_startup_timeout:
    'The provider did not start in time (the Host was busy). It is read again automatically.',
  provider_exited: 'The provider stopped before it answered. It is read again automatically.',
  invalid_protocol_response: 'The provider answered in a form Oysterun could not read.',
  response_too_large: 'The provider answer was too large to read.',
};
const failureText = (row: Json): string =>
  (row.reason === 'provider_query_failed' && FAILURE_CODES[row.error_code]) ||
  (row.reason === 'provider_query_failed' && typeof row.error_code === 'string' && row.error_code.startsWith('spawn_')
    ? 'The provider could not be started on this Host.'
    : '') ||
  REASONS[row.reason] ||
  'Plan usage is unavailable.';

function hostApi(method: string, path: string, body?: unknown): Promise<Json> {
  return requestOysterunSessionSurface<Json>(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const compact = (value: unknown) =>
  value == null
    ? 'Unknown'
    : new Intl.NumberFormat('en', {
        notation: 'compact',
        maximumFractionDigits: 1,
      }).format(Number(value));
function countdown(instant: string, now: number) {
  const minutes = Math.max(0, Math.ceil((Date.parse(instant) - now) / 60000));
  if (!Number.isFinite(minutes)) return 'Reset time unavailable';
  if (!minutes) return 'Reset due';
  const days = Math.floor(minutes / 1440),
    hours = Math.floor((minutes % 1440) / 60);
  return `Resets in ${days ? `${days}d ` : ''}${hours ? `${hours}h ` : ''}${minutes % 60}m`;
}

// P766 (Owner A): a card says how old its numbers are, so a saved result shown while it refreshes is clear.
function updatedAgo(instant: string, now: number) {
  const minutes = Math.floor((now - Date.parse(instant)) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'Updated just now';
  if (minutes < 60) return `Updated ${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Updated ${hours} hour${hours === 1 ? '' : 's'} ago`;
  return `Updated ${Math.floor(hours / 24)} days ago`;
}

function PlanLimits({ data, now, providers }: { data: Json | null; now: number; providers: readonly UsageProvider[] }) {
  return (
    <>
      <p className="usage-muted">
        Plan limits cover the whole provider account. Token Usage Statistics only count Oysterun
        work on this Host.
      </p>
      <div className="usage-grid">
        {providers.map((provider) => {
          const row = data?.providers?.find((item: Json) => item.provider === provider.id);
          return (
            <section className="usage-panel" key={provider.id}>
              <h3>
                <i className="usage-swatch" style={{ background: provider.color }} />
                {provider.name}
              </h3>
              {!row ? (
                <p className="usage-muted">Loading…</p>
              ) : row.status === 'request_failed' ? (
                <div className="usage-empty">
                  <strong>Unavailable</strong>
                  <p>{row.error || 'Something went wrong. Try again.'}</p>
                </div>
              ) : row.status !== 'available' ? (
                <div className="usage-empty">
                  <strong>No data</strong>
                  <p>{failureText(row)}</p>
                </div>
              ) : (
                row.windows.map((item: Json) => {
                  const used = Math.max(0, Math.min(100, Number(item.used_percent) || 0));
                  return (
                    <div className="usage-meter" key={item.label}>
                      <div>
                        <span>{item.label}</span>
                        <strong>{item.used_percent}% used</strong>
                      </div>
                      <div
                        className="usage-track"
                        role="progressbar"
                        aria-label={`${provider.name} ${item.label}`}
                        aria-valuenow={used}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <i style={{ width: `${used}%`, background: provider.color }} />
                      </div>
                      <small>{countdown(item.resets_at, now)}</small>
                    </div>
                  );
                })
              )}
              {row?.status === 'available' && row.fetched_at && (
                <p className="usage-muted usage-updated" data-oysterun-plan-limit-refreshing={row.refreshing ? 'true' : 'false'}>
                  {updatedAgo(row.fetched_at, now)}
                </p>
              )}
              <p className="usage-muted usage-source">
                Source: {provider.name} on this Host
              </p>
            </section>
          );
        })}
      </div>
    </>
  );
}

function UsageChart({
  data,
  width,
  onBar,
  providers,
}: {
  data: Json;
  width: number;
  onBar: (bucket: Json) => void;
  providers: readonly UsageProvider[];
}) {
  const left = 42,
    bottom = 160;
  const buckets: Json[] = data.buckets || [];
  const max = Math.max(
    1,
    ...buckets.map((bucket) =>
      Object.values<Json>(bucket.providers || {}).reduce(
        (sum, provider) => sum + Number(provider.total || 0),
        0
      )
    )
  );
  const column = (width - left) / Math.max(1, buckets.length);
  const labelStep = Math.max(1, Math.ceil(buckets.length / (width < 340 ? 4 : 7)));
  const bucketDescription = (bucket: Json) => {
    if (!bucket.recorded) return `${bucket.key}: Not recorded`;
    const total = Object.values<Json>(bucket.providers || {}).reduce(
      (sum, provider) => sum + Number(provider.total || 0),
      0
    );
    const providerSummary = providers.map((provider) => {
      const row = bucket.providers?.[provider.id];
      const models = (row?.models || [])
        .map((model: Json) => `${model.model || 'Unknown model'} ${compact(model.total)}`)
        .join(', ');
      return `${provider.name} ${compact(row?.total || 0)}${models ? `: ${models}` : ''}`;
    }).join('; ');
    return `${bucket.key}, ${compact(total)} tokens; ${providerSummary}`;
  };
  return (
    <svg
      className="usage-chart"
      viewBox={`0 0 ${width} 190`}
      role="img"
      aria-label={`Tokens per ${data.interval} by model`}
      onClick={(event) => {
        const bar = (event.target as Element).closest('[data-usage-bar]');
        const bucket = buckets[Number(bar?.getAttribute('data-usage-index'))];
        if (bucket) onBar(bucket);
      }}
    >
      <defs>
        <pattern
          id="usage-hatch"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1="0" x2="0" y1="0" y2="6" stroke="currentColor" opacity=".15" strokeWidth="2" />
        </pattern>
      </defs>
      <line x1={left} x2={width} y1="160" y2="160" stroke="currentColor" opacity=".2" />
      <text x="0" y="12" textAnchor="start">
        {compact(max)}
      </text>
      <text x="36" y="160" textAnchor="end">
        0
      </text>
      {buckets.map((bucket, index) => {
        const x = left + index * column;
        let accumulated = 0;
        const label =
          data.interval === 'hour'
            ? bucket.key.slice(-2)
            : data.interval === 'month'
            ? bucket.key
            : bucket.key.slice(5);
        const title = bucketDescription(bucket);
        const segments = providers.flatMap((provider) =>
          (bucket.providers?.[provider.id]?.models || []).map((model: Json) => ({
            provider: provider.id,
            model: model.model || '',
            modelIsReal: model.model_is_real === true,
            color: model.color || OTHER_MODEL_COLOR,
            total: Number(model.total || 0),
          }))
        ).sort(
          (a, b) =>
            MODEL_COLOR_ORDER.indexOf(a.color) - MODEL_COLOR_ORDER.indexOf(b.color) ||
            a.provider.localeCompare(b.provider) ||
            a.model.localeCompare(b.model)
        );
        return (
          <g
            key={bucket.key}
            data-usage-bar="true"
            data-usage-index={index}
            tabIndex={0}
            aria-label={title}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onBar(bucket);
              }
            }}
          >
            <title>{title}</title>
            {bucket.recorded ? (
              segments.map((segment) => {
                const height = (segment.total / max) * 140;
                if (!height) return null;
                accumulated += height;
                return (
                  <rect
                    key={`${segment.provider}:${segment.modelIsReal}:${segment.model}:${segment.color}`}
                    x={x + column * 0.15}
                    y={bottom - accumulated}
                    width={column * 0.7}
                    height={height}
                    fill={segment.color}
                    stroke="var(--panel,#fffdfa)"
                    strokeWidth="1"
                  />
                );
              })
            ) : (
              <rect x={x} y="20" width={column} height="140" fill="url(#usage-hatch)" />
            )}
            <rect x={x} y="20" width={column} height="145" fill="transparent" />
            {index % labelStep === 0 && (
              <text x={x + column / 2} y="182" textAnchor="middle">
                {label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function Statistics({
  data,
  range,
  interval,
  group,
  chartWidth,
  loading,
  onInterval,
  onGroup,
  expandedRows,
  onToggleRow,
  providers,
}: {
  data: Json;
  range: Range;
  interval: Interval;
  group: Group;
  chartWidth: number;
  loading: boolean;
  onInterval: (value: Interval) => void;
  onGroup: (value: Group) => void;
  expandedRows: Set<string>;
  onToggleRow: (key: string) => void;
  providers: readonly UsageProvider[];
}) {
  const [barDetail, setBarDetail] = useState<Json | null>(null);
  useEffect(() => setBarDetail(null), [data, loading, chartWidth]);
  const rangeLabel: Record<Range, string> = {
    today: 'Today',
    week: 'Last 7 days',
    month: 'Last 30 days',
    year: 'Last 12 months',
  };
  return (
    <div className="usage-stats" aria-busy={loading}>
      <p className="usage-range-caption">
        {rangeLabel[data.range as Range]} · {data.start_day} – {data.end_day}
        <br />
        Host time ({data.timezone})
      </p>
      <section className="usage-panel">
        <label className="usage-per">
          Tokens per{' '}
          <select
            aria-label="Tokens per"
            value={interval}
            onChange={(event) => onInterval(event.target.value as Interval)}
          >
            {INTERVALS[range].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <div className="usage-total">
          {compact(data.totals.total)} <small>tokens</small>
        </div>
        <div className="usage-legend usage-model-legend">
          {providers.map((provider) => {
            const row = data.providers.find((item: Json) => item.provider === provider.id);
            const colored = (row?.models || []).filter(
              (model: Json) => model.color !== OTHER_MODEL_COLOR
            );
            const other = (row?.models || []).filter(
              (model: Json) => model.color === OTHER_MODEL_COLOR
            );
            const otherTotal = other.reduce(
              (sum: number, model: Json) => sum + Number(model.total || 0),
              0
            );
            return (
              <div className="usage-model-legend-row" key={provider.id}>
                <strong>
                  {provider.name} <b>{compact(row?.total || 0)}</b>
                </strong>
                <div>
                  {colored.map((model: Json) => (
                    <span
                      className="usage-model-legend-item"
                      key={`${model.model_is_real}:${model.model || ''}`}
                    >
                      <i className="usage-swatch" style={{ background: model.color }} />
                      {model.model || 'Unknown model'} <b>{compact(model.total)}</b>
                    </span>
                  ))}
                  {other.length > 0 && (
                    <span className="usage-model-legend-item">
                      <i className="usage-swatch" style={{ background: OTHER_MODEL_COLOR }} />
                      {other.length} other {other.length === 1 ? 'model' : 'models'}{' '}
                      <b>{compact(otherTotal)}</b>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="usage-categories">
          {[
            ['input_uncached', 'Uncached input'],
            ['cache_read', 'Cache read'],
            ['cache_write', 'Cache write'],
            ['output', 'Output'],
          ].map(([key, label]) => (
            <span key={key}>
              {label} <b>{compact(data.totals[key])}</b>
            </span>
          ))}
        </div>
        <UsageChart data={data} width={chartWidth} onBar={setBarDetail} providers={providers} />
        <div className="usage-bar-detail usage-muted" aria-live="polite">
          {barDetail && (
            <>
              <strong>
                {barDetail.key} ·{' '}
                {compact(
                  Object.values<Json>(barDetail.providers || {}).reduce(
                    (sum, provider) => sum + Number(provider.total || 0),
                    0
                  )
                )}
              </strong>
              {providers.map((provider) => {
                const row = barDetail.providers?.[provider.id];
                return (
                  <div className="usage-bar-provider" key={provider.id}>
                    <strong>
                      {provider.name} {compact(row?.total || 0)}
                    </strong>
                    <div>
                      {(row?.models || []).map((model: Json) => (
                        <span
                          className="usage-model-legend-item"
                          key={`${model.model_is_real}:${model.model || ''}`}
                        >
                          <i className="usage-swatch" style={{ background: model.color }} />
                          {model.model || 'Unknown model'} {compact(model.total)}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
        <p className="usage-muted">
          Recorded since{' '}
          {new Date(data.recorded_since).toLocaleDateString('en', {
            timeZone: data.timezone,
            year: 'numeric',
            month: 'short',
            day: 'numeric',
          })}
          . Hatched area = Not recorded.
          {data.totals.incomplete ? ' Partial usage: some token categories were not reported.' : ''}
        </p>
      </section>
      <div className="usage-heading">
        <h3>Top 5</h3>
        <div className="usage-segment usage-small" role="group" aria-label="Rank by">
          {(['work', 'folder'] as Group[]).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={group === value}
              onClick={() => onGroup(value)}
            >
              {value === 'work' ? 'Session' : 'Folder'}
            </button>
          ))}
        </div>
      </div>
      <div className="usage-grid">
        {providers.map((provider) => {
          const row = data.providers.find((item: Json) => item.provider === provider.id);
          return (
            <section className="usage-panel" key={provider.id}>
              <div className="usage-heading">
                <h3>
                  <i className="usage-swatch" style={{ background: provider.color }} />
                  {provider.name}
                </h3>
                <span>{compact(row?.total || 0)}</span>
              </div>
              {row?.top?.length ? (
                row.top.map((item: Json) => {
                  const key = `${provider.id}:${item.kind}:${item.id || item.name}`;
                  const expanded = expandedRows.has(key);
                  return (
                    <div className="usage-rank" key={key}>
                      <button
                        type="button"
                        className="usage-rank-toggle"
                        aria-expanded={expanded}
                        onClick={() => onToggleRow(key)}
                      >
                        <span className="usage-rank-copy">
                          <span className="usage-rank-title">
                            <strong title={item.name}>{item.name}</strong>
                            <b>{compact(item.total)}</b>
                            <OysterunChevron variant="dropdown" size={16} expanded={expanded} className="usage-rank-chevron" />
                          </span>
                          {item.kind === 'folder' && item.subtitle && (
                            <small className="usage-rank-path" title={item.path}>
                              {item.subtitle}
                            </small>
                          )}
                          <small>
                            {item.kind === 'folder'
                              ? 'Agent folder'
                              : item.kind === 'scheduler'
                              ? 'Scheduler'
                              : 'Session'}{' '}
                            · {item.turns} {item.turns === 1 ? 'turn' : 'turns'}
                            {' · '}
                            {item.models?.length || 0}{' '}
                            {item.models?.length === 1 ? 'model' : 'models'}
                            {item.incomplete ? ' · partial usage' : ''}
                          </small>
                        </span>
                      </button>
                      <div className="usage-track">
                        <i
                          style={{
                            width: `${Math.max(
                              0,
                              row.top[0].total ? (item.total / row.top[0].total) * 100 : 0
                            )}%`,
                            background: provider.color,
                          }}
                        />
                      </div>
                      {expanded && (
                        <div className="usage-models">
                          {(item.models || []).map((model: Json) => (
                            <div
                              className="usage-model"
                              key={`${model.model_is_real}:${model.model || ''}`}
                            >
                              <div>
                                <strong className={model.model ? undefined : 'usage-unknown'}>
                                  <i className="usage-swatch" style={{ background: model.color }} />
                                  {model.model || 'Unknown model'}
                                  {model.incomplete ? <small> · partial usage</small> : null}
                                </strong>
                                <b>{compact(model.total)}</b>
                              </div>
                              <div className="usage-model-track">
                                <i
                                  style={{
                                    width: `${item.total ? (model.total / item.total) * 100 : 0}%`,
                                    background: model.color,
                                  }}
                                />
                              </div>
                              <div className="usage-model-categories">
                                {[
                                  ['input_uncached', 'Uncached input'],
                                  ['cache_read', 'Cache read'],
                                  ['cache_write', 'Cache write'],
                                  ['output', 'Output'],
                                ].map(([category, label]) => (
                                  <span key={category}>
                                    {label} <b>{compact(model[category])}</b>
                                  </span>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="usage-empty">
                  <strong>No data</strong>
                  <p>No {provider.name} usage recorded in this range.</p>
                </div>
              )}
              {row?.work_count > 5 && <p className="usage-muted">Top 5 of {row.work_count}</p>}
            </section>
          );
        })}
      </div>
      <p className="usage-muted">
        Same time range as the chart. Session: one row per Session; all runs of one schedule share
        one row. Folder: one row per Agent folder, titled by its Agent ID, with the path relative to
        the Browser Root.
      </p>
    </div>
  );
}

/** React owns both Usage tabs, Host loading, controls, and the 60-second refresh. */
export function UsageSurface() {
  const location = useLocation();
  const [tab, setTab] = useState<UsageTab>('limit');
  const [range, setRange] = useState<Range>('today');
  const [interval, setIntervalValue] = useState<Interval>('hour');
  const [group, setGroup] = useState<Group>('work');
  const [plan, setPlan] = useState<Json | null>(null);
  const [stats, setStats] = useState<Json | null>(null);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [visibleProviders, setVisibleProviders] = useState<readonly UsageProvider[]>([]);
  const [providerCheckError, setProviderCheckError] = useState('');
  // P781: the Relay refused this tab's reads because the Oysterun traffic is used up.
  const [trafficLimited, setTrafficLimited] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [nextRefresh, setNextRefresh] = useState(Date.now());
  // beta.32 usage-page.mjs: every tab, range or group click starts a new request, even for the
  // already selected value; only the newest request may update the page.
  const [requestSeq, setRequestSeq] = useState(0);
  const generation = useRef(0);
  const usageTelemetryRecordedRef = useRef(false);
  useEffect(() => {
    // P832: record explicit Usage page entry once (exclude multi-source loads & 60s auto-refresh).
    if (usageTelemetryRecordedRef.current) return;
    usageTelemetryRecordedRef.current = true;
    void recordOysterunHostTelemetryFeature('usage');
  }, []);
  const planRef = useRef<Json | null>(null);
  const visibleProvidersRef = useRef<readonly UsageProvider[]>([]);
  const lastBgPlanErrorRef = useRef('');
  const lastBgProviderCheckErrorRef = useRef('');
  planRef.current = plan;
  visibleProvidersRef.current = visibleProviders;
  const viewRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [heldHeight, setHeldHeight] = useState(0);
  // beta.32: the chart is drawn at the page width (usage-view width - 56, from 280 to 980).
  const measureChart = () =>
    Math.max(280, Math.min(980, (viewRef.current?.clientWidth || 756) - 56));
  const [chartWidth, setChartWidth] = useState(700);
  useLayoutEffect(() => {
    setChartWidth(measureChart());
    const onResize = () => setChartWidth(measureChart());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const path = useMemo(
    () =>
      tab === 'limit'
        ? '/usage/plan-limits'
        : `/usage/statistics?range=${range}&interval=${interval}&group=${group}`,
    [tab, range, interval, group]
  );
  const load = useCallback(async (options: { background?: boolean } = {}) => {
    const id = ++generation.current;
    const isBg = options.background === true;
    // P594 / P602: the Tunnel Traffic and Machine tabs read their own data.
    if (tab === 'tunnel' || tab === 'machine') {
      setLoading(false);
      setHeldHeight(0);
      return;
    }
    // beta.32 keeps the shown content (marked busy) and its height until the new reply arrives.
    setHeldHeight(wrapRef.current?.offsetHeight || 0);
    setChartWidth(measureChart());
    setLoading(true);
    if (!isBg) {
      setError('');
      setProviderCheckError('');
    }
    setTrafficLimited(false);
    try {
      // P668 / P825 H24 (Owner Q6 = A): settle all 5 provider requests independently; preserve surviving
      // cards on partial failure, never fake provider_query_failed on transport/HTTP errors, and coordinate
      // with P806 installation check after Promise.all so only one top notice appears.
      const readPlanLimits = async (): Promise<{
        providers: Json[];
        requestError: string;
        trafficLimited: boolean;
      }> => {
        const failedRow = (provider: string) => ({ provider, status: 'no_data', reason: 'provider_query_failed' });
        const existingRowFor = (provider: string): Json | undefined =>
          planRef.current?.providers?.find(
            (item: Json) => item.provider === provider && item.status !== 'request_failed'
          );
        let firstRequestError = '';
        let sawTrafficLimit = false;
        const ask = (provider: string, wait: boolean) =>
          hostApi('GET', `/usage/plan-limits?provider=${encodeURIComponent(provider)}${wait ? '&wait=1' : ''}`)
            .then((answer) => answer.providers?.[0] || failedRow(provider));
        const show = (row: Json) => {
          if (id === generation.current) {
            setPlan((current: Json | null) => ({
              providers: [
                ...(current?.providers || []).filter((item: Json) => item.provider !== row.provider),
                row,
              ],
            }));
          }
          return row;
        };
        const recordRequestFailure = (providerId: string, reason: unknown): Json => {
          if (isOysterunTrafficLimitError(reason)) {
            sawTrafficLimit = true;
          } else if (!firstRequestError) {
            firstRequestError = oysterunTranslateUserError(reason, { isUpload: false });
          }
          const preserved = existingRowFor(providerId);
          if (preserved) return preserved;
          return {
            provider: providerId,
            status: 'request_failed',
            error: isOysterunTrafficLimitError(reason)
              ? 'Traffic limit reached.'
              : oysterunTranslateUserError(reason, { isUpload: false }),
          };
        };
        // P766 (Owner A): a saved result is shown at once; when the Host is reading again, the new
        // result replaces it when that read finishes (the saved numbers stay if this second request fails).
        const rows = await Promise.all(
          PROVIDERS.map((provider) =>
            ask(provider.id, false)
              .catch((reason) => recordRequestFailure(provider.id, reason))
              .then(show)
              .then((row: Json) =>
                row.refreshing
                  ? ask(provider.id, true).then(show, (waitReason) => {
                      if (isOysterunTrafficLimitError(waitReason)) sawTrafficLimit = true;
                      else if (!firstRequestError) {
                        firstRequestError = oysterunTranslateUserError(waitReason, { isUpload: false });
                      }
                      return row;
                    })
                  : row
              )
          )
        );
        return { providers: rows, requestError: firstRequestError, trafficLimited: sawTrafficLimit };
      };
      // P551: a provider whose installation check has not finished yet (the Host answers
      // `detection_timed_out`; its command was found) keeps its card instead of disappearing
      // until the next refresh.
      const stillChecking = (provider: ProviderInstallationResponse) =>
        provider.installation?.state === 'not_installed' &&
        provider.installation?.reason === 'detection_timed_out';
      const readInstalled = (providerResult: { catalog: Json | null; error: string }) => {
        const catalogProviders: ProviderInstallationResponse[] = providerResult.catalog?.providers || [];
        const installedIds = new Set(
          catalogProviders
            .filter((provider: ProviderInstallationResponse) => provider.installation
              ? provider.installation.state === 'installed' || provider.installation.state === 'update_required' ||
                stillChecking(provider)
              : provider.command_available === true)
            .map((provider: ProviderInstallationResponse) => provider.id)
        );
        const providers = providerResult.error
          ? visibleProvidersRef.current.length > 0
            ? visibleProvidersRef.current
            : []
          : PROVIDERS.filter((provider) => installedIds.has(provider.id));
        return { installedIds, providers };
      };
      // P781: a read the Relay refused for the Oysterun limit is not a provider-check failure; the page shows the
      // limit's explanation instead (the shell shows it too).
      // P806: silently retry once on transient foreground-reconnect errors (AbortError / ConnectionError / network error)
      // before surfacing the single-sentence provider check error.
      const readProviderInstallation = async (): Promise<{ catalog: Json | null; error: string; limited: boolean }> => {
        try {
          const catalog = await hostApi('GET', '/providers?view=installation');
          return { catalog, error: '', limited: false };
        } catch (reason) {
          if (isOysterunTrafficLimitError(reason)) return { catalog: null, error: '', limited: true };
          if (id !== generation.current) return { catalog: null, error: '', limited: false };
          if (isTransientProviderCheckError(reason)) {
            await new Promise<void>((resolve) => {
              window.setTimeout(resolve, TRANSIENT_PROVIDER_CHECK_RETRY_DELAY_MS);
            });
            if (id !== generation.current) return { catalog: null, error: '', limited: false };
            try {
              const catalog = await hostApi('GET', '/providers?view=installation');
              return { catalog, error: '', limited: false };
            } catch (retryReason) {
              if (isOysterunTrafficLimitError(retryReason)) return { catalog: null, error: '', limited: true };
              return { catalog: null, error: USAGE_PROVIDER_CHECK_FAILURE, limited: false };
            }
          }
          return { catalog: null, error: USAGE_PROVIDER_CHECK_FAILURE, limited: false };
        }
      };
      const providerRead = readProviderInstallation();
      // P668 correction 1: draw installed cards progressively on success; defer error notices until after Promise.all
      // so Plan limit failures and P806 installation check never stack two top notices.
      void providerRead.then((providerResult) => {
        if (id !== generation.current) return;
        if (!providerResult.error) {
          setVisibleProviders(readInstalled(providerResult).providers);
        }
        if (providerResult.limited) setTrafficLimited(true);
      });
      const [data, providerResult] = await Promise.all([
        tab === 'limit' ? readPlanLimits() : hostApi('GET', path),
        providerRead,
      ]);
      if (id !== generation.current) return;
      const { installedIds, providers } = readInstalled(providerResult);
      setVisibleProviders(providers);
      const anyTrafficLimited =
        providerResult.limited || (tab === 'limit' && Boolean(data.trafficLimited));
      if (anyTrafficLimited) {
        setTrafficLimited(true);
        setError('');
        lastBgPlanErrorRef.current = '';
        // Only suppress P806 provider-check error when the provider-check itself hit the P781 limit;
        // a real non-limit /providers failure (e.g. HTTP 503) still surfaces honestly.
        if (providerResult.limited || !providerResult.error) {
          setProviderCheckError('');
          lastBgProviderCheckErrorRef.current = '';
        } else if (!isBg || lastBgProviderCheckErrorRef.current !== providerResult.error) {
          lastBgProviderCheckErrorRef.current = isBg ? providerResult.error : '';
          setProviderCheckError(providerResult.error);
        }
      } else if (tab === 'limit') {
        setPlan({ providers: data.providers });
        const planReqError = typeof data.requestError === 'string' ? data.requestError : '';
        if (planReqError) {
          // Suppress secondary P806 check error when Plan limit already surfaced a request-layer error.
          setProviderCheckError('');
          lastBgProviderCheckErrorRef.current = '';
          if (!isBg || lastBgPlanErrorRef.current !== planReqError) {
            lastBgPlanErrorRef.current = isBg ? planReqError : '';
            setError(planReqError);
          }
        } else {
          lastBgPlanErrorRef.current = '';
          if (isBg) setError('');
          if (providerResult.error) {
            if (!isBg || lastBgProviderCheckErrorRef.current !== providerResult.error) {
              lastBgProviderCheckErrorRef.current = isBg ? providerResult.error : '';
              setProviderCheckError(providerResult.error);
            }
          } else {
            lastBgProviderCheckErrorRef.current = '';
            setProviderCheckError('');
          }
        }
      } else {
        setProviderCheckError(providerResult.error);
        const providerRows = (data.providers || []).filter((provider: Json) =>
          installedIds.has(provider.provider)
        );
        const categories = ['input_uncached', 'cache_read', 'cache_write', 'output'];
        const totals = Object.fromEntries(
          ['total', ...categories].map((key) => [
            key,
            providerRows.reduce((sum: number, provider: Json) => sum + Number(provider[key] || 0), 0),
          ])
        );
        const filteredData = {
          ...data,
          providers: providerRows,
          totals: {
            ...data.totals,
            ...totals,
            incomplete: providerRows.some((provider: Json) => provider.incomplete === true),
          },
          buckets: (data.buckets || []).map((bucket: Json) => ({
            ...bucket,
            providers: Object.fromEntries(
              Object.entries(bucket.providers || {}).filter(([providerId]) =>
                installedIds.has(providerId)
              )
            ),
          })),
        };
        setStats(filteredData);
        const visible = new Set<string>();
        for (const provider of providerRows) {
          for (const item of provider.top || []) {
            visible.add(`${provider.provider}:${item.kind}:${item.id || item.name}`);
          }
        }
        setExpandedRows((current) => new Set([...current].filter((key) => visible.has(key))));
      }
    } catch (reason) {
      if (id !== generation.current) return;
      if (isOysterunTrafficLimitError(reason)) setTrafficLimited(true);
      else if (tab === 'limit') {
        const msg = oysterunTranslateUserError(reason, { isUpload: false });
        if (!isBg || lastBgPlanErrorRef.current !== msg) {
          lastBgPlanErrorRef.current = isBg ? msg : '';
          setError(msg);
        }
      } else setError(oysterunTranslateUserError(reason, { isUpload: false }));
    } finally {
      if (id === generation.current) {
        setLoading(false);
        setHeldHeight(0);
        setNextRefresh(Date.now() + 60000);
      }
    }
    // requestSeq restarts the request for a click on the already selected value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tab, requestSeq]);
  useEffect(() => {
    void load();
    return () => {
      generation.current += 1;
    };
  }, [load]);
  useEffect(() => {
    if (providerCheckError) {
      showOysterunShellNotice(providerCheckError, {
        error: true,
        dedupeKey: USAGE_PROVIDER_CHECK_NOTICE_KEY,
      });
    } else {
      resolveOysterunShellNotice?.(USAGE_PROVIDER_CHECK_NOTICE_KEY);
    }
  }, [providerCheckError]);
  useEffect(
    () => () => {
      resolveOysterunShellNotice?.(USAGE_PROVIDER_CHECK_NOTICE_KEY);
    },
    []
  );
  useEffect(() => {
    if (error) showOysterunShellNotice(error, { error: true });
  }, [error]);
  useEffect(() => {
    // beta.32 counts down and refreshes every 60 seconds on the Plan limit tab only.
    if (tab !== 'limit') return undefined;
    const timer = window.setInterval(() => {
      const value = Date.now();
      setNow(value);
      if (value >= nextRefresh && !loading) void load({ background: true });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [load, loading, nextRefresh, tab]);
  const chooseTab = (value: UsageTab) => {
    setTab(value);
    setRequestSeq((seq) => seq + 1);
  };
  const chooseRange = (value: Range) => {
    setRange(value);
    if (!INTERVALS[value].includes(interval)) setIntervalValue(INTERVALS[value][0]);
    setRequestSeq((seq) => seq + 1);
  };
  const chooseGroup = (value: Group) => {
    setGroup(value);
    setRequestSeq((seq) => seq + 1);
  };
  return (
    <SharedHostFrame title="Usage" backPath="/app/sessions" chatTitle>
      <div
        id="usage-view"
        ref={viewRef}
        className={`view view-page-scroll${location.pathname === '/app/usage' ? ' active' : ''}`}
        data-oysterun-usage-renderer="react"
      >
        <div
          className="usage-wrap"
          ref={wrapRef}
          style={loading && heldHeight ? { minHeight: heldHeight } : undefined}
        >
          <div className="usage-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'limit'}
              onClick={() => chooseTab('limit')}
            >
              Plan limit
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'stats'}
              onClick={() => chooseTab('stats')}
            >
              Token Usage Statistics
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tunnel'}
              onClick={() => chooseTab('tunnel')}
            >
              Tunnel Traffic
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'machine'}
              onClick={() => chooseTab('machine')}
            >
              Machine
            </button>
          </div>
          {tab === 'machine' ? (
            <MachineStats />
          ) : tab === 'tunnel' ? (
            <TunnelTraffic key={requestSeq} />
          ) : tab === 'limit' ? (
            <>
              <div className="usage-countdown" role="status" aria-live="off">
                {loading
                  ? 'Updating…'
                  : `Next update in ${Math.max(
                      0,
                      Math.ceil((nextRefresh - now) / 1000)
                    )}s · every 60 seconds`}
              </div>
              {trafficLimited ? <OysterunTrafficLimitCard tab="limit" /> : <PlanLimits data={plan} now={now} providers={visibleProviders} />}
            </>
          ) : (
            <>
              <div className="usage-segment" role="group" aria-label="Time range">
                {(Object.keys(INTERVALS) as Range[]).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={range === value}
                    onClick={() => chooseRange(value)}
                  >
                    {value[0].toUpperCase() + value.slice(1)}
                  </button>
                ))}
              </div>
              {trafficLimited ? (
                <OysterunTrafficLimitCard tab="statistics" />
              ) : error ? (
                <div className="empty-state">Usage statistics are unavailable.</div>
              ) : stats ? (
                <Statistics
                  data={stats}
                  range={range}
                  interval={interval}
                  group={group}
                  chartWidth={chartWidth}
                  loading={loading}
                  onInterval={setIntervalValue}
                  onGroup={chooseGroup}
                  expandedRows={expandedRows}
                  onToggleRow={(key) =>
                    setExpandedRows((current) => {
                      const next = new Set(current);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      return next;
                    })
                  }
                  providers={visibleProviders}
                />
              ) : loading ? (
                <p className="usage-muted">Loading…</p>
              ) : null}
            </>
          )}
        </div>
      </div>
    </SharedHostFrame>
  );
}
