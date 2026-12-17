import { basename, join, relative, resolve, isAbsolute } from 'node:path';
import { usageLocalTime } from './usage-store.mjs';
export const USAGE_INTERVALS = { today: ['hour'], week: ['day'], month: ['day', 'week'], year: ['day', 'week', 'month'] };
const categories = ['input_uncached', 'cache_read', 'cache_write', 'output'];
const PROVIDER_COLORS = { claude: '#b96335', codex: '#2f74c0', xai: '#2b9069' };
const RANKED_MODEL_COLORS = ['#eda100', '#e87ba4', '#6250d6'];
export const USAGE_OTHER_MODEL_COLOR = '#a39888';
const dayShift = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
function startDay(today, range) {
  if (range !== 'year') return dayShift(today, 1 - ({ today: 1, week: 7, month: 30 }[range]));
  const [y, m, d] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return dayShift(`${y - 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`, 1);
}
const blank = ({ models = false } = {}) => ({ input_uncached: null, cache_read: null, cache_write: null, output: null, total: 0, turns: 0, incomplete: 0,
  ...(models ? { _models: new Map() } : {}) });
const modelKey = row => `${row.model_is_real === 1 ? 'real' : 'legacy'}:${row.model ?? ''}`;
function add(target, row, includeModels = true) {
  for (const key of categories) if (row[key] != null) target[key] = (target[key] || 0) + row[key];
  target.total += categories.reduce((sum, key) => sum + (row[key] || 0), 0);
  target.turns += row.turn_count ?? row.turns_reported ?? 1;
  target.incomplete += row.turns_incomplete ?? (row.complete ? 0 : 1);
  if (includeModels && target._models instanceof Map) {
    const key = modelKey(row);
    let model = target._models.get(key);
    if (!model) {
      model = { model: row.model ?? null, model_is_real: row.model_is_real === 1, ...blank() };
      target._models.set(key, model);
    }
    add(model, row, false);
  }
}
function allTimeModelColors(store) {
  const totals = new Map();
  const rows = store.db.prepare(`SELECT provider, model,
    SUM(COALESCE(input_uncached, 0) + COALESCE(cache_read, 0) +
        COALESCE(cache_write, 0) + COALESCE(output, 0)) total
    FROM usage_daily WHERE model_is_real=1 AND model IS NOT NULL
    GROUP BY provider, model`).all();
  for (const row of rows) {
    const key = `${row.provider}:${row.model}`;
    totals.set(key, row.total || 0);
  }
  const colors = new Map();
  const providerWinners = new Set();
  for (const provider of Object.keys(PROVIDER_COLORS)) {
    const candidates = [...totals].filter(([key]) => key.startsWith(`${provider}:`))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (candidates[0]) {
      colors.set(candidates[0][0], PROVIDER_COLORS[provider]);
      providerWinners.add(candidates[0][0]);
    }
  }
  [...totals].filter(([key]) => !providerWinners.has(key))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, RANKED_MODEL_COLORS.length)
    .forEach(([key], index) => colors.set(key, RANKED_MODEL_COLORS[index]));
  return colors;
}
function finalizeAggregate(value, provider, colors) {
  const { _models, ...aggregate } = value;
  if (!(_models instanceof Map)) return aggregate;
  const models = [..._models.values()].map((model) => ({
    ...model,
    color: model.model_is_real && model.model
      ? colors.get(`${provider}:${model.model}`) || USAGE_OTHER_MODEL_COLOR
      : USAGE_OTHER_MODEL_COLOR,
  })).sort((a, b) => b.total - a.total || String(a.model || '').localeCompare(String(b.model || '')));
  return { ...aggregate, models };
}
function bucketKey(day, hour, interval) {
  if (interval === 'hour') return `${day}T${String(hour).padStart(2, '0')}`;
  if (interval === 'month') return day.slice(0, 7);
  if (interval === 'week') return dayShift(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));
  return day;
}
// Display names are resolved when read (R1022-OF7/OF9): rows stay keyed by Session/schedule id or
// absolute folder, and the recorded title is used only when the Session or schedule no longer exists.
export function createUsageDisplayResolver({ liveSession, historySessions, schedules, projectForFolder, browseRoot, realpath, deriveAgentId }) {
  let history = null, scheduleNames = null, root;
  const attempt = (read, fallback) => { try { return read(); } catch { return fallback; } };
  const sessionsById = () => history ||= new Map(attempt(historySessions, []).map(row => [row.session_id, row]));
  const real = path => attempt(() => realpath(path), resolve(path));
  return {
    sessionName(id) {
      const live = attempt(() => liveSession(id), null);
      return live?.sessionName || sessionsById().get(id)?.session_name || null;
    },
    scheduleName(id) {
      scheduleNames ||= new Map(attempt(schedules, []).map(schedule => [schedule.id, schedule.name]));
      return scheduleNames.get(id) || null;
    },
    folder(path) {
      const folder = real(path);
      if (root === undefined) root = attempt(() => real(browseRoot()), null);
      const inside = root && (folder === root || folder.startsWith(root + '/'));
      const rel = inside ? relative(root, folder) : '';
      // A Start Folder below a project belongs to the project (direct Browser Root child) that contains it.
      const project = rel ? join(root, rel.split('/')[0]) : folder;
      const owner = [...sessionsById().values()].find(row => row.agent_folder && real(row.agent_folder) === folder);
      const agentId = attempt(() => projectForFolder(folder).project_id, null) || owner?.agent_id
        || (project !== folder && attempt(() => projectForFolder(project).project_id, null)) || deriveAgentId(basename(project));
      return { agent_id: agentId, subtitle: inside ? (rel || '.') : folder };
    },
  };
}
function displayItem(item, resolver) {
  if (!resolver) return item.kind === 'folder' ? { ...item, path: item.id, subtitle: '' } : item;
  if (item.kind === 'folder') {
    if (!isAbsolute(item.id)) return { ...item, path: item.id, subtitle: '' };
    const { agent_id, subtitle } = resolver.folder(item.id);
    return { ...item, name: agent_id, path: item.id, subtitle };
  }
  const workId = item.id.slice(item.kind.length + 1);
  const current = item.kind === 'scheduler' ? resolver.scheduleName(workId) : resolver.sessionName(workId);
  return current ? { ...item, name: current } : item;
}
export function readUsageStatistics(store, { range = 'today', interval = USAGE_INTERVALS[range]?.[0], group = 'work', now = store.clock(), resolver = null, sessionId = '' } = {}) {
  if (!USAGE_INTERVALS[range]?.includes(interval) || !['work', 'folder'].includes(group)) {
    throw Object.assign(new Error('Invalid usage range, interval or grouping'), { status: 400 });
  }
  const timezone = store.timezone;
  const today = usageLocalTime(now, timezone).local_day, start = startDay(today, range);
  const recordedDay = usageLocalTime(store.recordedSince, timezone).local_day;
  // Daily rows survive archiving. Today is excluded from archiving, so hour detail remains available.
  const allRows = interval === 'hour'
    ? store.db.prepare('SELECT * FROM usage_turn WHERE local_day=?').all(today)
    : store.db.prepare('SELECT * FROM usage_daily WHERE local_day>=? AND local_day<=?').all(start, today);
  // P611: `oysterun usage tokens --session-id` reads one Session's usage.
  const rows = sessionId ? allRows.filter(row => row.work_kind === 'session' && row.work_id === sessionId) : allRows;
  const buckets = new Map();
  for (let day = start; day <= today; day = dayShift(day, 1)) {
    for (let hour = 0; hour < (interval === 'hour' ? 24 : 1); hour++) {
      const key = bucketKey(day, hour, interval);
      if (!buckets.has(key)) buckets.set(key, { key, start_day: day, end_day: day, recorded: day >= recordedDay, providers: {} });
      const bucket = buckets.get(key); bucket.end_day = day; bucket.recorded ||= day >= recordedDay;
    }
  }
  const colors = allTimeModelColors(store);
  const providers = ['claude', 'codex', 'xai', 'agy', 'opencode'].map(provider => ({ provider, ...blank({ models: true }), items: new Map() }));
  for (const row of rows) {
    const rowTurns = row.turn_count ?? row.turns_reported ?? 1;
    if (rowTurns === 0 && categories.every((category) => row[category] == null)) continue;
    const provider = providers.find(p => p.provider === row.provider); if (!provider) continue;
    add(provider, row);
    const key = bucketKey(row.local_day, row.local_hour, interval), bucket = buckets.get(key);
    if (bucket) add(bucket.providers[row.provider] ||= blank({ models: true }), row);
    const id = group === 'folder' ? (row.agent_folder || '') : `${row.work_kind}:${row.work_id}`;
    let item = provider.items.get(id);
    if (!item) {
      item = { id, kind: group === 'folder' ? 'folder' : row.work_kind, name: group === 'folder' ? (row.agent_folder || 'Unknown folder') : row.schedule_name || row.session_title || row.work_id, ...blank({ models: true }) };
      provider.items.set(id, item);
    }
    add(item, row);
  }
  const totals = blank(); for (const p of providers) add(totals, { ...p, turns_reported: p.turns, turns_incomplete: p.incomplete }, false);
  return { range, interval, group, ...(sessionId ? { session_id: sessionId } : {}), timezone, start_day: start, end_day: today, recorded_since: store.recordedSince, totals,
    buckets: [...buckets.values()].map(bucket => ({ ...bucket, providers: Object.fromEntries(Object.entries(bucket.providers)
      .map(([provider, value]) => [provider, finalizeAggregate(value, provider, colors)])) })),
    providers: providers.map(({ items, ...p }) => ({ ...finalizeAggregate(p, p.provider, colors), work_count: items.size,
      top: [...items.values()].sort((a, b) => b.total - a.total || a.id.localeCompare(b.id)).slice(0, 5)
        .map(item => displayItem(finalizeAggregate(item, p.provider, colors), resolver)) })) };
}
