// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';

import { UsageStore } from './usage-store.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex');
const beta34Dimensions = ['local_day', 'tz', 'provider', 'model', 'work_kind', 'work_id', 'agent_folder', 'source'];
const currentDimensions = ['local_day', 'tz', 'provider', 'model', 'model_is_real', 'work_kind', 'work_id', 'agent_folder', 'source'];
const counters = ['input_uncached', 'cache_read', 'cache_write', 'output', 'reasoning'];

function createBeta34Schema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS limit_snapshot (provider TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS usage_turn (
      usage_id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE,
      completed_at_utc TEXT NOT NULL, local_day TEXT NOT NULL, local_hour INTEGER NOT NULL, tz TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT, session_id TEXT, session_title TEXT,
      schedule_id TEXT, schedule_name TEXT, run_id TEXT,
      work_kind TEXT NOT NULL, work_id TEXT NOT NULL, agent_folder TEXT, source TEXT NOT NULL,
      origin_session_id TEXT, input_uncached INTEGER, cache_read INTEGER, cache_write INTEGER,
      output INTEGER, reasoning INTEGER, provider_total INTEGER, complete INTEGER NOT NULL,
      raw_usage TEXT NOT NULL, adapter_version TEXT, normalize_version INTEGER NOT NULL,
      provider_state TEXT, finalized INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS usage_daily (
      bucket_key TEXT PRIMARY KEY, local_day TEXT NOT NULL, tz TEXT NOT NULL, provider TEXT NOT NULL,
      model TEXT, work_kind TEXT NOT NULL, work_id TEXT NOT NULL, agent_folder TEXT, source TEXT NOT NULL,
      session_title TEXT, schedule_name TEXT,
      input_uncached INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER, reasoning INTEGER,
      turns_reported INTEGER NOT NULL, turns_incomplete INTEGER NOT NULL,
      first_at TEXT NOT NULL, last_at TEXT NOT NULL, known_counts TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS usage_archived_identity (dedupe_key TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS usage_archive_file (
      local_day TEXT PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL, row_count INTEGER NOT NULL,
      committed_at TEXT NOT NULL);
    INSERT OR IGNORE INTO usage_meta VALUES ('recording_started_at', '2026-10-01T00:00:00.000Z');
  `);
}

function beta34BucketKey(row) {
  return hash(JSON.stringify(beta34Dimensions.map((key) => row[key])));
}

function currentBucketKey(row) {
  return hash(JSON.stringify(currentDimensions.map((key) => row[key])));
}

function beta34WriteDaily(db, row) {
  const bucketKey = beta34BucketKey(row);
  const old = db.prepare('SELECT * FROM usage_daily WHERE bucket_key=?').get(bucketKey);
  const known = old ? JSON.parse(old.known_counts) : {};
  const result = {
    bucket_key: bucketKey,
    ...Object.fromEntries(beta34Dimensions.map((key) => [key, row[key]])),
    session_title: row.session_title,
    schedule_name: row.schedule_name,
  };
  for (const key of counters) {
    known[key] = (known[key] || 0) + (row[key] == null ? 0 : 1);
    const sum = (old?.[key] ?? 0) + (row[key] ?? 0);
    result[key] = known[key] > 0 ? sum : null;
  }
  result.turns_reported = (old?.turns_reported || 0) + 1;
  result.turns_incomplete = (old?.turns_incomplete || 0) + (row.complete ? 0 : 1);
  result.first_at = old?.first_at && old.first_at < row.completed_at_utc ? old.first_at : row.completed_at_utc;
  result.last_at = old?.last_at && old.last_at > row.completed_at_utc ? old.last_at : row.completed_at_utc;
  result.known_counts = JSON.stringify(known);
  const columns = Object.keys(result);
  db.prepare(`INSERT OR REPLACE INTO usage_daily (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
    .run(...Object.values(result));
}

function makeRoot(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, dbPath: join(root, 'oysterun.sqlite') };
}

function baseRow(overrides = {}) {
  return {
    local_day: '2026-11-01', tz: 'UTC', provider: 'claude', model: 'default',
    work_kind: 'session', work_id: 'session', agent_folder: '/fixture', source: 'chat',
    session_title: 'Before upgrade', schedule_name: null,
    input_uncached: 100, cache_read: 2, cache_write: 3, output: 4, reasoning: 5,
    complete: 1, completed_at_utc: '2026-11-01T01:00:00.000Z',
    ...overrides,
  };
}

test('usage daily survives beta.34 upgrade, rollback, and second upgrade without double counting', async (t) => {
  const { dbPath } = makeRoot(t, 'p427-beta34-cycle-');
  const first = baseRow();
  let db = new Database(dbPath);
  createBeta34Schema(db);
  beta34WriteDaily(db, first);
  db.close();

  await t.test('upgrade from a beta.34-shaped usage database', () => {
    const store = new UsageStore({ dbPath, timezone: 'UTC' });
    const rows = store.db.prepare('SELECT * FROM usage_daily').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].model_is_real, 0);
    assert.equal(rows[0].bucket_key, currentBucketKey(rows[0]));
    assert.equal(rows[0].input_uncached, 100);
    store.close();
  });

  await t.test('beta.34 can roll back, read, and append without a crash or double counting', () => {
    db = new Database(dbPath);
    createBeta34Schema(db);
    beta34WriteDaily(db, baseRow({
      session_title: 'During rollback', input_uncached: 30, cache_read: 7, cache_write: 11,
      output: 13, reasoning: 17, completed_at_utc: '2026-11-01T02:00:00.000Z',
    }));
    const aggregate = db.prepare(`SELECT count(*) rows, sum(input_uncached) input_uncached,
      sum(cache_read) cache_read, sum(cache_write) cache_write, sum(output) output,
      sum(reasoning) reasoning, sum(turns_reported) turns_reported
      FROM usage_daily WHERE provider='claude' AND model='default'`).get();
    assert.deepEqual(aggregate, { rows: 2, input_uncached: 130, cache_read: 9,
      cache_write: 14, output: 17, reasoning: 22, turns_reported: 2 });
    db.close();
  });

  await t.test('second upgrade merges the rollback bucket into the existing new key', () => {
    let store = new UsageStore({ dbPath, timezone: 'UTC' });
    let rows = store.db.prepare('SELECT * FROM usage_daily').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].bucket_key, currentBucketKey(rows[0]));
    assert.equal(rows[0].session_title, 'During rollback');
    assert.deepEqual(counters.map((key) => rows[0][key]), [130, 9, 14, 17, 22]);
    assert.equal(rows[0].turns_reported, 2);
    assert.equal(rows[0].turns_incomplete, 0);
    assert.equal(rows[0].first_at, '2026-11-01T01:00:00.000Z');
    assert.equal(rows[0].last_at, '2026-11-01T02:00:00.000Z');
    assert.deepEqual(JSON.parse(rows[0].known_counts), Object.fromEntries(counters.map((key) => [key, 2])));
    store.close();

    store = new UsageStore({ dbPath, timezone: 'UTC' });
    rows = store.db.prepare('SELECT * FROM usage_daily').all();
    assert.equal(rows.length, 1);
    assert.deepEqual(counters.map((key) => rows[0][key]), [130, 9, 14, 17, 22]);
    assert.equal(rows[0].turns_reported, 2);
    store.close();
  });
});

test('100k-row beta.34 daily-key repair prepares once and reports startup duration', (t) => {
  const { dbPath } = makeRoot(t, 'p427-beta34-large-');
  const db = new Database(dbPath);
  createBeta34Schema(db);
  const insert = db.prepare(`INSERT INTO usage_daily VALUES
    (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.transaction(() => {
    for (let index = 0; index < 100_000; index += 1) {
      const row = baseRow({ work_id: `session-${index}`, session_title: `Session ${index}` });
      insert.run(beta34BucketKey(row), row.local_day, row.tz, row.provider, row.model,
        row.work_kind, row.work_id, row.agent_folder, row.source, row.session_title, row.schedule_name,
        row.input_uncached, row.cache_read, row.cache_write, row.output, row.reasoning, 1, 0,
        row.completed_at_utc, row.completed_at_utc,
        JSON.stringify(Object.fromEntries(counters.map((key) => [key, 1]))));
    }
  })();
  db.close();

  const started = performance.now();
  const store = new UsageStore({ dbPath, timezone: 'UTC' });
  const elapsed = performance.now() - started;
  assert.equal(store.db.prepare('SELECT count(*) count FROM usage_daily').get().count, 100_000);
  assert.equal(store.db.prepare("SELECT count(*) count FROM usage_daily WHERE model_is_real=0").get().count, 100_000);
  const sample = store.db.prepare("SELECT * FROM usage_daily WHERE work_id='session-99999'").get();
  assert.equal(sample.bucket_key, currentBucketKey(sample));
  store.close();
  t.diagnostic(`P427 100k usage_daily startup key repair: ${elapsed.toFixed(1)} ms`);
});
