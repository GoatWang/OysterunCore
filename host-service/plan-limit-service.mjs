export const PLAN_LIMIT_CACHE_MS = 60_000;
export const PLAN_LIMIT_MAX_BACKOFF_MS = 15 * 60_000;
// P668: a failed read is tried once more after a few seconds before the backoff starts.
export const PLAN_LIMIT_QUICK_RETRY_MS = 3_000;
export const PLAN_LIMIT_PROVIDERS = ['codex', 'claude', 'xai', 'agy', 'opencode'];
const number = (v) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const percent = (v) => number(v) !== null && v >= 0 ? v : null;
const iso = (v) => {
  if (v == null || v === '') return null;
  const date = new Date(typeof v === 'number' ? v * 1000 : v);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
export const noPlanData = (reason) => ({ status: 'no_data', reason, windows: [] });
function window(id, label, used, minutes, reset) {
  return { id, label, used_percent: percent(used), window_duration_mins: number(minutes), resets_at: iso(reset) };
}
export function normalizePlanLimits(provider, value) {
  const windows = [];
  if (provider === 'codex') {
    if (value?.account?.type === 'apiKey') return noPlanData('api_key_login');
    const snapshots = value?.rateLimitsByLimitId && Object.keys(value.rateLimitsByLimitId).length
      ? Object.entries(value.rateLimitsByLimitId) : [['default', value?.rateLimits || value]];
    for (const [limitId, snapshot] of snapshots) {
      for (const key of ['primary', 'secondary']) {
        const item = snapshot?.[key];
        if (!item || percent(item.usedPercent) === null) continue;
        const mins = number(item.windowDurationMins);
        const label = mins === 300 ? '5-hour' : mins === 10080 ? 'Weekly' : mins ? `${mins}-minute` : 'Provider window';
        windows.push({ ...window(`${limitId}:${key}`, label, item.usedPercent, mins, item.resetsAt), limit_id: limitId });
      }
    }
  } else if (provider === 'claude') {
    if (value?.rate_limits_available === false) return noPlanData('plan_limits_unavailable_for_login');
    const names = { five_hour: ['5-hour', 300], seven_day: ['Weekly', 10080],
      seven_day_oauth_apps: ['Weekly OAuth apps', 10080], seven_day_opus: ['Weekly Opus', 10080], seven_day_sonnet: ['Weekly Sonnet', 10080] };
    for (const [key, [label, mins]] of Object.entries(names)) {
      const item = value?.rate_limits?.[key];
      if (percent(item?.utilization) !== null) windows.push(window(key, label, item.utilization, mins, item.resets_at));
    }
    for (const [index, item] of (Array.isArray(value?.rate_limits?.model_scoped) ? value.rate_limits.model_scoped : []).entries()) {
      if (percent(item?.utilization) !== null) windows.push(window(`model:${index}`, `Weekly ${String(item.display_name || 'model').slice(0, 80)}`, item.utilization, 10080, item.resets_at));
    }
  } else if (provider === 'agy') {
    const periods = new Map([['weekly', ['Weekly', 10080]], ['5h', ['5-hour', 300]]]);
    for (const group of Array.isArray(value?.groups) ? value.groups : []) {
      if (typeof group?.name !== 'string' || !group.name.trim() || !Array.isArray(group.buckets)) continue;
      for (const bucket of group.buckets) {
        const period = periods.get(bucket?.window);
        const remaining = number(bucket?.remaining_fraction);
        if (!period || remaining === null || remaining < 0 || remaining > 1 ||
            typeof bucket.id !== 'string' || !bucket.id.trim()) continue;
        const reset = typeof bucket.reset_time === 'string' && Date.parse(bucket.reset_time) > 0 ? bucket.reset_time : null;
        windows.push(window(bucket.id, `${group.name} · ${period[0]}`, Math.round((1 - remaining) * 100), period[1], reset));
      }
    }
  } else if (provider === 'xai') {
    const config = value?.config || value;
    let used = percent(config?.creditUsagePercent);
    if (used === null && number(value?.monthlyLimit?.val) > 0 && number(value?.usage?.totalUsed?.val) !== null) {
      used = value.usage.totalUsed.val / value.monthlyLimit.val * 100;
    }
    const start = iso(config?.currentPeriod?.start || config?.billingPeriodStart || value?.billingCycle?.billingPeriodStart);
    const end = iso(config?.currentPeriod?.end || config?.billingPeriodEnd || value?.billingCycle?.billingPeriodEnd);
    const mins = start && end && end > start ? (Date.parse(end) - Date.parse(start)) / 60000 : null;
    if (used !== null) windows.push(window('billing', 'Billing period', used, mins, end));
  }
  return windows.length ? { status: 'available', reason: null, windows } : noPlanData('provider_did_not_report_limits');
}
// P668 (Owner A): a short code for why a read failed, never message text, stderr, tokens or account ids.
const KNOWN_ERROR_CODES = new Set([
  'provider_unavailable', 'plan_limit_timeout', 'auth_required',
  'model_discovery_guardian_startup_timeout', 'model_discovery_guardian_control_lost',
  'model_discovery_cleanup_failed', 'ABORT_ERR',
]);
const KNOWN_ERROR_MESSAGES = new Map([
  ['Quota provider exited', 'provider_exited'],
  ['Invalid quota protocol response', 'invalid_protocol_response'],
  ['Quota response exceeds limit', 'response_too_large'],
  ['Quota reader closed', 'reader_closed'],
  ['Experimental quota method absent', 'method_absent'],
]);
export function planLimitErrorCode(error) {
  const code = error?.code;
  if (typeof code === 'number' && Number.isInteger(code)) return `rpc_error_${code}`;
  if (typeof code === 'string' && KNOWN_ERROR_CODES.has(code)) return code;
  // Node spawn errors (ENOENT, EACCES, ...): the errno name only.
  if (typeof code === 'string' && /^E[A-Z0-9]{2,15}$/.test(code)) return `spawn_${code}`;
  if (error?.name === 'AbortError') return 'aborted';
  return KNOWN_ERROR_MESSAGES.get(error?.message) || 'unknown_error';
}
export function planLimitFailure(error) {
  const failed = (reason) => ({ ...noPlanData(reason), error_code: planLimitErrorCode(error) });
  if (error?.code === 'provider_unavailable') return failed('provider_unavailable');
  if (error?.code === 'plan_limit_timeout' || error?.name === 'AbortError') return failed('provider_timeout');
  if (error?.code === -32601) return failed('provider_method_unsupported');
  if (error?.code === 'auth_required') return failed('authentication_required');
  return failed('provider_query_failed');
}

export class PlanLimitService {
  constructor({ readers, clock = () => Date.now(), saveSnapshot = () => {}, loadSnapshot = () => null,
    onFailure = () => {}, quickRetryMs = PLAN_LIMIT_QUICK_RETRY_MS,
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()) }) {
    this.readers = readers; this.clock = clock; this.saveSnapshot = saveSnapshot;
    this.onFailure = onFailure; this.quickRetryMs = quickRetryMs; this.wait = wait;
    this.cache = new Map(); this.pending = new Map(); this.failures = new Map(); this.generation = new Map();
    for (const provider of PLAN_LIMIT_PROVIDERS) {
      // P766: an expired snapshot is kept too; a good one is shown at once while a new read runs.
      const snapshot = loadSnapshot(provider);
      if (snapshot) this.cache.set(provider, snapshot);
    }
  }
  publish(provider, data, source) {
    const now = this.clock();
    const failures = data.status === 'available' ? 0 : (this.failures.get(provider) || 0) + 1;
    this.failures.set(provider, failures);
    const delay = failures ? Math.min(PLAN_LIMIT_MAX_BACKOFF_MS, PLAN_LIMIT_CACHE_MS * 2 ** Math.min(10, failures - 1)) : PLAN_LIMIT_CACHE_MS;
    const result = { provider, ...data, source, fetched_at: new Date(now).toISOString(), next_refresh_at: new Date(now + delay).toISOString(), backoff_ms: failures ? delay : 0 };
    this.cache.set(provider, result);
    this.saveSnapshot(provider, result);
    return result;
  }
  observeCodexUpdate(value) {
    const normalized = normalizePlanLimits('codex', value);
    if (normalized.status !== 'available') return;
    this.generation.set('codex', (this.generation.get('codex') || 0) + 1);
    this.publish('codex', normalized, 'account/rateLimits/updated');
  }
  async get(provider, { wait = false } = {}) {
    if (!PLAN_LIMIT_PROVIDERS.includes(provider)) throw new Error('Unknown usage provider');
    const cached = this.cache.get(provider);
    if (cached && Date.parse(cached.next_refresh_at) > this.clock()) return cached;
    const operation = this.pending.get(provider) || this.read(provider);
    // P766 (Owner A): the last good result is answered at once while one read per provider runs in the
    // background; `wait` answers when that read finishes. A failure or a first read is waited for as before.
    if (!wait && cached?.status === 'available') return { ...cached, refreshing: true };
    return operation;
  }
  read(provider) {
    const generation = this.generation.get(provider) || 0;
    const read = () => Promise.resolve().then(() => this.readers[provider]()).then(
      (raw) => normalizePlanLimits(provider, raw), (error) => planLimitFailure(error),
    );
    // P668: a transient failure (one shared stall made every provider fail at once) is read again once after a
    // few seconds; only a second failure is published and starts the backoff. Every failure is recorded.
    const readWithRetry = async () => {
      const first = await read();
      if (!first.error_code) return first;
      const retry = first.reason === 'provider_query_failed';
      this.recordFailure(provider, first, 1, retry);
      if (!retry) return first;
      await this.wait(this.quickRetryMs);
      const second = await read();
      if (second.error_code) this.recordFailure(provider, second, 2, false);
      return second;
    };
    const operation = readWithRetry()
      .then((data) => generation !== (this.generation.get(provider) || 0) ? this.cache.get(provider) : this.publish(provider, data, 'quota_read'))
      .finally(() => this.pending.delete(provider));
    this.pending.set(provider, operation);
    operation.catch(() => {});
    return operation;
  }
  recordFailure(provider, data, attempt, willRetry) {
    try {
      this.onFailure({ provider, reason: data.reason, error_code: data.error_code, attempt, will_retry: willRetry });
    } catch {}
  }
  async getAll() { return { providers: await Promise.all(PLAN_LIMIT_PROVIDERS.map((provider) => this.get(provider))) }; }
}
