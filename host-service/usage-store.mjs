import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync, openSync, closeSync, writeFileSync, fsyncSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { preparePrivateStorageFile } from './atomic-file.mjs';
import { assertStoragePath } from './storage-layout.mjs';
import { normalizeUsage, codexTurnUsage, TOKEN_CATEGORIES, USAGE_NORMALIZE_VERSION } from './usage-normalization.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex');
const dimensions = ['local_day', 'tz', 'provider', 'model', 'model_is_real', 'work_kind', 'work_id', 'agent_folder', 'source'];
const counters = [...TOKEN_CATEGORIES, 'reasoning'];

function repairUsageDailyBucketKeys(db) {
  const rows = db.prepare('SELECT * FROM usage_daily');
  const findBucket = db.prepare('SELECT * FROM usage_daily WHERE bucket_key=?');
  const renameBucket = db.prepare('UPDATE usage_daily SET bucket_key=? WHERE bucket_key=?');
  const mergeBucket = db.prepare(`UPDATE usage_daily SET
    session_title=?, schedule_name=?, input_uncached=?, cache_read=?, cache_write=?, output=?, reasoning=?,
    turns_reported=?, turns_incomplete=?, first_at=?, last_at=?, known_counts=? WHERE bucket_key=?`);
  const deleteBucket = db.prepare('DELETE FROM usage_daily WHERE bucket_key=?');
  db.transaction(() => {
    for (const row of rows.all()) {
      const bucketKey = hash(JSON.stringify(dimensions.map((key) => row[key])));
      if (bucketKey === row.bucket_key) continue;
      const existing = findBucket.get(bucketKey);
      if (!existing) {
        renameBucket.run(bucketKey, row.bucket_key);
        continue;
      }
      if (dimensions.some((key) => existing[key] !== row[key])) {
        throw new Error('Usage daily bucket key collision has mismatched dimensions');
      }
      const existingKnown = JSON.parse(existing.known_counts);
      const rowKnown = JSON.parse(row.known_counts);
      const known = Object.fromEntries(counters.map((key) => [key,
        Number(existingKnown[key] || 0) + Number(rowKnown[key] || 0)]));
      const latest = row.last_at > existing.last_at ? row : existing;
      mergeBucket.run(
        latest.session_title ?? existing.session_title ?? row.session_title,
        latest.schedule_name ?? existing.schedule_name ?? row.schedule_name,
        ...counters.map((key) => known[key] > 0
          ? Number(existing[key] || 0) + Number(row[key] || 0)
          : null),
        Number(existing.turns_reported || 0) + Number(row.turns_reported || 0),
        Number(existing.turns_incomplete || 0) + Number(row.turns_incomplete || 0),
        existing.first_at < row.first_at ? existing.first_at : row.first_at,
        existing.last_at > row.last_at ? existing.last_at : row.last_at,
        JSON.stringify(known),
        bucketKey,
      );
      deleteBucket.run(row.bucket_key);
    }
  })();
}

export function usageLocalTime(instant, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return { local_day: `${parts.year}-${parts.month}-${parts.day}`, local_hour: Number(parts.hour) };
}

export class UsageStore {
  constructor({ dbPath, archiveDir = join(dirname(dbPath), 'usage-archive'),
    clock = () => new Date(), timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
    archiveFault = () => {}, recoverOpenTurns = false }) {
    this.clock = clock; this.timezone = timezone; this.archiveDir = archiveDir; this.archiveFault = archiveFault;
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    preparePrivateStorageFile(dbPath);
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS limit_snapshot (provider TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_turn (
        usage_id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE,
        turn_key TEXT,
        completed_at_utc TEXT NOT NULL, local_day TEXT NOT NULL, local_hour INTEGER NOT NULL, tz TEXT NOT NULL,
        provider TEXT NOT NULL, model TEXT, model_is_real INTEGER NOT NULL DEFAULT 0,
        turn_count INTEGER NOT NULL DEFAULT 1, session_id TEXT, session_title TEXT,
        schedule_id TEXT, schedule_name TEXT, run_id TEXT,
        work_kind TEXT NOT NULL, work_id TEXT NOT NULL, agent_folder TEXT, source TEXT NOT NULL,
        origin_session_id TEXT, input_uncached INTEGER, cache_read INTEGER, cache_write INTEGER,
        output INTEGER, reasoning INTEGER, provider_total INTEGER, complete INTEGER NOT NULL,
        raw_usage TEXT NOT NULL, adapter_version TEXT, normalize_version INTEGER NOT NULL,
        provider_state TEXT, finalized INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS usage_turn_completed ON usage_turn(completed_at_utc);
      CREATE TABLE IF NOT EXISTS usage_daily (
        bucket_key TEXT PRIMARY KEY, local_day TEXT NOT NULL, tz TEXT NOT NULL, provider TEXT NOT NULL,
        model TEXT, model_is_real INTEGER NOT NULL DEFAULT 0,
        work_kind TEXT NOT NULL, work_id TEXT NOT NULL, agent_folder TEXT, source TEXT NOT NULL,
        session_title TEXT, schedule_name TEXT,
        input_uncached INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER, reasoning INTEGER,
        turns_reported INTEGER NOT NULL, turns_incomplete INTEGER NOT NULL,
        first_at TEXT NOT NULL, last_at TEXT NOT NULL, known_counts TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_archived_identity (dedupe_key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS usage_archive_file (
        local_day TEXT PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL, row_count INTEGER NOT NULL,
        committed_at TEXT NOT NULL);
    `);
    const turnColumns = new Set(this.db.pragma('table_info(usage_turn)').map((column) => column.name));
    if (!turnColumns.has('turn_key')) this.db.exec('ALTER TABLE usage_turn ADD COLUMN turn_key TEXT');
    if (!turnColumns.has('model_is_real')) this.db.exec('ALTER TABLE usage_turn ADD COLUMN model_is_real INTEGER NOT NULL DEFAULT 0');
    if (!turnColumns.has('turn_count')) this.db.exec('ALTER TABLE usage_turn ADD COLUMN turn_count INTEGER NOT NULL DEFAULT 1');
    this.db.exec('UPDATE usage_turn SET turn_key=dedupe_key WHERE turn_key IS NULL');
    this.db.exec('CREATE INDEX IF NOT EXISTS usage_turn_key ON usage_turn(turn_key)');
    const dailyColumns = new Set(this.db.pragma('table_info(usage_daily)').map((column) => column.name));
    if (!dailyColumns.has('model_is_real'))
      this.db.exec('ALTER TABLE usage_daily ADD COLUMN model_is_real INTEGER NOT NULL DEFAULT 0');
    // Always repair keys: a process can stop after ALTER TABLE but before the first rekey transaction.
    repairUsageDailyBucketKeys(this.db);
    this.db.prepare('INSERT OR IGNORE INTO usage_meta VALUES (?, ?)').run('recording_started_at', this.clock().toISOString());
    this.writeTransaction = this.db.transaction((event, attribution) => this.writeEvent(event, attribution));
    // Rows still open when this Host stopped have no complete final provider response.
    if (recoverOpenTurns) this.db.transaction(() => {
      for (const row of this.db.prepare('SELECT * FROM usage_turn WHERE finalized=0').all()) {
        this.updateDaily(row, -1);
        this.db.prepare('UPDATE usage_turn SET finalized=1, complete=0 WHERE usage_id=?').run(row.usage_id);
        this.updateDaily({ ...row, finalized: 1, complete: 0 }, 1);
      }
    })();
  }
  saveLimitSnapshot(provider, snapshot) {
    this.db.prepare('INSERT OR REPLACE INTO limit_snapshot VALUES (?, ?)').run(provider, JSON.stringify(snapshot));
  }
  loadLimitSnapshot(provider) {
    const row = this.db.prepare('SELECT payload FROM limit_snapshot WHERE provider=?').get(provider);
    return row ? JSON.parse(row.payload) : null;
  }
  get recordedSince() { return this.db.prepare("SELECT value FROM usage_meta WHERE key='recording_started_at'").get().value; }
  record(event, attribution) { return this.writeTransaction(event, attribution); }
  writeEvent(event, attribution) {
    if (!Array.isArray(event?.model_usages) || event.model_usages.length === 0) {
      return this.write(event, attribution);
    }
    if (!event?.key || !event.provider) throw new Error('Usage needs provider and stable turn identity');
    const turnKey = JSON.stringify([event.provider, event.key]);
    const entries = event.model_usages
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => ({ ...entry, model: typeof entry.model === 'string' && entry.model ? entry.model : null }))
      .sort((a, b) => String(a.model || '').localeCompare(String(b.model || '')));
    if (!entries.length) return this.write({ ...event, model_usages: undefined }, attribution);
    const desiredKeys = entries.map((entry) => JSON.stringify([event.provider, event.key, entry.model]));
    if (this.db.prepare('SELECT 1 FROM usage_archived_identity WHERE dedupe_key=?').get(turnKey) ||
        desiredKeys.every((key) => this.db.prepare('SELECT 1 FROM usage_archived_identity WHERE dedupe_key=?').get(key))) return false;
    for (const previous of this.db.prepare('SELECT * FROM usage_turn WHERE turn_key=?').all(turnKey)) {
      this.updateDaily(previous, -1);
      this.db.prepare('DELETE FROM usage_turn WHERE usage_id=?').run(previous.usage_id);
    }
    return entries.map((entry, index) => this.write({
      ...event,
      key: event.key,
      usage: entry.usage,
      model: entry.model,
      model_is_real: entry.model_is_real !== false,
      model_usages: undefined,
      turn_key: turnKey,
      dedupe_key: desiredKeys[index],
      turn_count: index === 0 ? (event.turn_count ?? 1) : 0,
    }, attribution));
  }
  write(event, attribution) {
    if (!event?.key || !event.provider) throw new Error('Usage needs provider and stable turn identity');
    const turnKey = event.turn_key || JSON.stringify([event.provider, event.key]);
    const key = event.dedupe_key || turnKey;
    if (this.db.prepare('SELECT 1 FROM usage_archived_identity WHERE dedupe_key=?').get(key)) return false;
    const previous = this.db.prepare('SELECT * FROM usage_turn WHERE dedupe_key=?').get(key);
    let state = null;
    let payload = event.usage;
    if (event.codexTokenUsage) {
      state = codexTurnUsage(event.codexTokenUsage, previous?.provider_state ? JSON.parse(previous.provider_state) : null);
      payload = state.usage;
    } else if (previous && payload == null) {
      // A terminal event without usage must not erase already-reported counts.
      if (event.finalized && !previous.finalized) {
        this.updateDaily(previous, -1);
        const completed = event.completed_at || this.clock().toISOString();
        const time = usageLocalTime(completed, previous.tz);
        this.db.prepare('UPDATE usage_turn SET finalized=1, completed_at_utc=?, local_day=?, local_hour=? WHERE dedupe_key=?')
          .run(completed, time.local_day, time.local_hour, key);
        this.updateDaily({ ...previous, finalized: 1, completed_at_utc: completed, ...time }, 1);
      }
      return false;
    }
    const normalized = normalizeUsage(event.provider, payload);
    const instant = previous?.finalized ? previous.completed_at_utc : event.completed_at || this.clock().toISOString();
    const tz = previous?.tz || this.timezone;
    const a = previous || attribution;
    const row = {
      usage_id: hash(key), dedupe_key: key, turn_key: turnKey,
      completed_at_utc: instant, ...usageLocalTime(instant, tz), tz,
      provider: event.provider, model: event.model ?? a.model ?? null,
      model_is_real: Number(event.model_is_real === true || previous?.model_is_real === 1),
      turn_count: event.turn_count ?? previous?.turn_count ?? 1,
      session_id: a.session_id ?? null, session_title: a.session_title ?? null,
      schedule_id: a.schedule_id ?? null, schedule_name: a.schedule_name ?? null, run_id: a.run_id ?? null,
      work_kind: a.schedule_id ? 'scheduler' : 'session', work_id: a.schedule_id || a.session_id || a.run_id,
      agent_folder: a.agent_folder ?? null, source: a.source || (a.schedule_id ? 'scheduler' : 'chat'),
      origin_session_id: a.origin_session_id ?? null,
      ...normalized, complete: Number(normalized.complete), raw_usage: JSON.stringify(normalized.raw_usage),
      adapter_version: event.adapter_version || previous?.adapter_version || '1', normalize_version: USAGE_NORMALIZE_VERSION,
      provider_state: state ? JSON.stringify(state) : previous?.provider_state ?? null,
      finalized: Number(event.finalized === true || previous?.finalized === 1),
    };
    if (!row.work_id) throw new Error('Usage needs executing Session or Scheduler run attribution');
    if (previous) this.updateDaily(previous, -1);
    const columns = Object.keys(row);
    this.db.prepare(`INSERT OR REPLACE INTO usage_turn (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(row));
    this.updateDaily(row, 1);
    return row;
  }
  updateDaily(row, sign) {
    const bucket_key = hash(JSON.stringify(dimensions.map((key) => row[key])));
    const old = this.db.prepare('SELECT * FROM usage_daily WHERE bucket_key=?').get(bucket_key);
    const known = old ? JSON.parse(old.known_counts) : {};
    const result = { bucket_key, ...Object.fromEntries(dimensions.map((key) => [key, row[key]])),
      session_title: row.session_title, schedule_name: row.schedule_name };
    for (const key of counters) {
      known[key] = (known[key] || 0) + (row[key] == null ? 0 : sign);
      const sum = (old?.[key] ?? 0) + (row[key] ?? 0) * sign;
      result[key] = known[key] > 0 ? sum : null;
    }
    result.turns_reported = (old?.turns_reported || 0) + (row.turn_count ?? 1) * sign;
    result.turns_incomplete = (old?.turns_incomplete || 0) + (row.complete ? 0 : sign);
    result.first_at = old?.first_at && old.first_at < row.completed_at_utc ? old.first_at : row.completed_at_utc;
    result.last_at = old?.last_at && old.last_at > row.completed_at_utc ? old.last_at : row.completed_at_utc;
    result.known_counts = JSON.stringify(known);
    if (result.turns_reported === 0 && Object.values(known).every((value) => value <= 0)) {
      if (old) this.db.prepare('DELETE FROM usage_daily WHERE bucket_key=?').run(bucket_key);
      return;
    }
    const columns = Object.keys(result);
    this.db.prepare(`INSERT OR REPLACE INTO usage_daily (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(result));
  }
  archive(now = this.clock()) {
    const cutoff = new Date(now.getTime() - 86400000).toISOString();
    const today = usageLocalTime(now, this.timezone).local_day;
    const rows = this.db.prepare('SELECT * FROM usage_turn WHERE completed_at_utc < ? AND local_day <> ? AND finalized=1 ORDER BY completed_at_utc, usage_id').all(cutoff, today);
    const days = Map.groupBy(rows, (row) => row.local_day);
    let archived = 0;
    for (const [day, candidates] of days) {
      const path = join(this.archiveDir, day.slice(0, 4), day.slice(5, 7), `usage-turn-${day}.jsonl.gz`);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      assertStoragePath(path); assertStoragePath(`${path}.tmp`);
      const manifest = this.db.prepare('SELECT * FROM usage_archive_file WHERE local_day=?').get(day);
      if (manifest && !existsSync(path)) throw new Error('Committed usage archive is missing');
      const existing = existsSync(path) ? gunzipSync(readFileSync(path)).toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
      if (manifest) {
        const committed = existing.filter((row) => this.db.prepare('SELECT 1 FROM usage_archived_identity WHERE dedupe_key=?').get(row.dedupe_key));
        const committedText = committed.map((row) => JSON.stringify(row)).join('\n') + '\n';
        if (committed.length !== manifest.row_count || hash(committedText) !== manifest.sha256) throw new Error('Committed usage archive checksum mismatch');
      }
      const records = new Map(existing.map((row) => [row.dedupe_key, row]));
      // A renamed archive can precede its DB commit. Replaying this merge is idempotent.
      for (const row of candidates) records.set(row.dedupe_key, row);
      const content = [...records.values()].map((row) => JSON.stringify(row)).join('\n') + '\n';
      const digest = hash(content);
      const temporary = `${path}.tmp`;
      writeFileSync(temporary, gzipSync(content), { mode: 0o600 });
      const fd = openSync(temporary, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); }
      const verified = gunzipSync(readFileSync(temporary)).toString('utf8');
      if (hash(verified) !== digest || verified.trim().split('\n').length !== records.size) throw new Error('Usage archive verification failed');
      this.archiveFault('before_rename');
      renameSync(temporary, path);
      const dirFd = openSync(dirname(path), 'r'); try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
      this.archiveFault('after_rename');
      this.db.transaction(() => {
        this.db.prepare('INSERT OR REPLACE INTO usage_archive_file VALUES (?, ?, ?, ?, ?)').run(day, path, digest, records.size, now.toISOString());
        for (const row of candidates) {
          this.db.prepare('INSERT OR IGNORE INTO usage_archived_identity VALUES (?)').run(row.dedupe_key);
          this.db.prepare('INSERT OR IGNORE INTO usage_archived_identity VALUES (?)').run(row.turn_key || row.dedupe_key);
          this.db.prepare('DELETE FROM usage_turn WHERE dedupe_key=?').run(row.dedupe_key);
        }
        this.archiveFault('before_commit');
      })();
      archived += candidates.length;
    }
    this.db.prepare('INSERT OR REPLACE INTO usage_meta VALUES (?, ?)').run('archive_last_run', now.toISOString());
    return archived;
  }
  startArchiveJob({ onError = () => {} } = {}) {
    const tick = () => {
      const now = this.clock();
      const local = usageLocalTime(now, this.timezone);
      const minute = Number(new Intl.DateTimeFormat('en', { timeZone: this.timezone, minute: '2-digit' }).format(now));
      const beforeDailyRun = local.local_hour < 3 || (local.local_hour === 3 && minute < 30);
      const dueDay = beforeDailyRun ? new Date(Date.parse(`${local.local_day}T00:00:00Z`) - 86400000).toISOString().slice(0, 10) : local.local_day;
      const last = this.db.prepare("SELECT value FROM usage_meta WHERE key='archive_last_due_day'").get()?.value;
      if (!last || last < dueDay) {
        try {
          this.archive(now);
          this.db.prepare('INSERT OR REPLACE INTO usage_meta VALUES (?, ?)').run('archive_last_due_day', dueDay);
        } catch (error) { onError(error); }
      }
    };
    tick();
    this.timer = setInterval(tick, 60000); this.timer.unref();
  }
  close() { clearInterval(this.timer); this.db.close(); }
}
