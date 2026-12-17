// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { UsageStore } from './usage-store.mjs';
import { normalizeUsage } from './usage-normalization.mjs';
const attribution = { session_id: 'session-a', session_title: 'A', model: 'model', agent_folder: '/task/a', source: 'chat' };
function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'p346-'));
  const store = new UsageStore({ dbPath: join(dir, 'oysterun.sqlite'), timezone: 'UTC', clock: () => new Date('2026-10-25T04:00:00Z'), ...options });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return store;
}
const claude = (key = 'thread:prompt') => ({ provider: 'claude', key, finalized: true,
  usage: { inputTokens: 10, cachedReadTokens: 20, cachedWriteTokens: 30, outputTokens: 40, thoughtTokens: 5, totalTokens: 100 } });
test('three providers retain disjoint categories and unknown fields', () => {
  assert.deepEqual(Object.fromEntries(['input_uncached', 'cache_read', 'cache_write', 'output', 'reasoning'].map((key) => [key, normalizeUsage('claude', claude().usage)[key]])),
    { input_uncached: 10, cache_read: 20, cache_write: 30, output: 40, reasoning: 5 });
  const codex = normalizeUsage('codex', { inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, reasoningOutputTokens: 10 });
  assert.equal(codex.input_uncached + codex.cache_read + codex.cache_write + codex.output, 120);
  assert.equal(codex.reasoning, 10);
  assert.equal(codex.cache_write, null);
  assert.equal(codex.complete, false);
  assert.equal(normalizeUsage('xai', null).input_uncached, null);
  assert.equal(normalizeUsage('xai', { inputTokens: 2, outputTokens: 3 }).complete, false);
  assert.equal(normalizeUsage('claude', { inputTokens: -1, outputTokens: Infinity }).input_uncached, null);
});
test('turn/daily writes are atomic and repeat events update, never double count', (t) => {
  const store = fixture(t);
  store.record(claude(), attribution); store.record(claude(), attribution);
  assert.equal(store.db.prepare('SELECT count(*) n FROM usage_turn').get().n, 1);
  assert.equal(store.db.prepare('SELECT turns_reported FROM usage_daily').get().turns_reported, 1);
  store.db.exec("CREATE TRIGGER reject_usage BEFORE INSERT ON usage_daily BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.throws(() => store.record(claude('second'), attribution), /injected/);
  assert.equal(store.db.prepare('SELECT count(*) n FROM usage_turn').get().n, 1);
});
test('Codex cumulative notifications count all calls once, ignore duplicate and older totals', (t) => {
  const store = fixture(t);
  const event = (total, last) => ({ provider: 'codex', key: 'thread:turn', codexTokenUsage: {
    total: { inputTokens: total, cachedInputTokens: total / 2, outputTokens: total / 10 },
    last: { inputTokens: last, cachedInputTokens: last / 2, outputTokens: last / 10 },
  } });
  store.record(event(1000, 100), attribution);
  store.record(event(1200, 200), attribution);
  store.record(event(1200, 200), attribution);
  store.record(event(1000, 100), attribution);
  store.record({ provider: 'codex', key: 'thread:turn', finalized: true }, attribution);
  const row = store.db.prepare('SELECT * FROM usage_turn').get();
  assert.equal(row.input_uncached, 150); assert.equal(row.cache_read, 150); assert.equal(row.output, 30);
  assert.equal(row.finalized, 1);
  assert.equal(store.db.prepare('SELECT turns_reported FROM usage_daily').get().turns_reported, 1);
});
test('attribution separates schedules, folders and source without rewriting historical snapshots', (t) => {
  const store = fixture(t);
  store.record(claude('a'), attribution);
  store.record(claude('b'), { ...attribution, schedule_id: 'schedule', schedule_name: 'Daily', run_id: 'run1', source: 'scheduler' });
  store.record(claude('c'), { ...attribution, schedule_id: 'schedule', schedule_name: 'Daily', run_id: 'run2', source: 'scheduler' });
  store.record(claude('d'), { ...attribution, source: 'callback', origin_session_id: 'sender' });
  store.record(claude('a'), { ...attribution, agent_folder: '/renamed' });
  const daily = store.db.prepare('SELECT * FROM usage_daily ORDER BY source').all();
  assert.equal(daily.length, 3);
  assert.equal(daily.find((r) => r.source === 'scheduler').turns_reported, 2);
  assert.equal(daily.find((r) => r.source === 'scheduler').work_id, 'schedule');
  assert.equal(store.db.prepare("SELECT agent_folder FROM usage_turn WHERE source='chat'").get().agent_folder, '/task/a');
  assert.equal(store.recordedSince, '2026-10-25T04:00:00.000Z');
});
for (const crash of ['before_rename', 'after_rename', 'before_commit']) {
  test(`archive recovery at ${crash}, permanent daily totals and replay dedupe`, (t) => {
    let armed = true;
    const store = fixture(t, { archiveFault: (point) => { if (armed && point === crash) throw new Error('crash'); } });
    store.record({ ...claude(), completed_at: '2026-10-23T01:00:00Z' }, attribution);
    store.record({ ...claude('recent'), completed_at: '2026-10-24T05:00:00Z' }, attribution);
    const before = store.db.prepare('SELECT * FROM usage_daily').all();
    assert.throws(() => store.archive(), /crash/);
    assert.equal(store.db.prepare('SELECT count(*) n FROM usage_turn').get().n, 2);
    armed = false;
    assert.equal(store.archive(), 1);
    assert.deepEqual(store.db.prepare('SELECT * FROM usage_daily').all(), before);
    const manifest = store.db.prepare('SELECT * FROM usage_archive_file').get();
    assert.equal(manifest.row_count, 1);
    assert.equal(gunzipSync(readFileSync(manifest.path)).toString().trim().split('\n').length, 1);
    assert.equal(store.record(claude(), attribution), false);
    assert.equal(store.archive(), 0);
  });
}
test('DST: current local day remains available even if older than 24h; unfinished rows stay', (t) => {
  const store = fixture(t, { timezone: 'America/New_York', clock: () => new Date('2026-11-02T04:30:00Z') });
  store.record({ ...claude(), completed_at: '2026-11-01T04:15:00Z' }, attribution);
  store.record({ ...claude('unfinished'), finalized: false, completed_at: '2026-10-20T04:15:00Z' }, attribution);
  assert.equal(store.archive(), 0);
});

test('Grok whole-prompt ACP includes both cache categories; partial totals stay incomplete', () => {
  const usage = { inputTokens: 100, cachedReadTokens: 60, cacheCreationTokens: 10,
    outputTokens: 20, reasoningTokens: 5, totalTokens: 120 };
  const normalized = normalizeUsage('xai', usage);
  assert.equal(normalized.input_uncached, 30);
  assert.equal(normalized.cache_write, 10);
  assert.equal(normalized.reasoning, 5);
  assert.equal(normalized.complete, true);
  assert.equal(normalizeUsage('xai', { ...usage, usageIsIncomplete: true }).complete, false);
});
test('daily archive starts catch-up and does not erase archives on a missing-file recovery', (t) => {
  const store = fixture(t);
  store.record({ ...claude(), completed_at: '2026-10-23T01:00:00Z' }, attribution);
  store.startArchiveJob();
  const manifest = store.db.prepare('SELECT * FROM usage_archive_file').get();
  assert.ok(manifest);
  rmSync(manifest.path);
  store.record({ ...claude('another'), completed_at: '2026-10-23T02:00:00Z' }, attribution);
  assert.throws(() => store.archive(), /missing/);
  assert.equal(store.db.prepare('SELECT count(*) n FROM usage_turn').get().n, 1);
});

test('Host crash recovery seals open rows as incomplete, and later provider totals still deduplicate', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'p346-reopen-'));
  const options = { dbPath: join(root, 'oysterun.sqlite'), timezone: 'UTC' };
  let store = new UsageStore(options);
  store.record({ ...claude(), finalized: false }, attribution);
  const since = store.recordedSince;
  store.close();
  store = new UsageStore({ ...options, recoverOpenTurns: true });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  assert.equal(store.recordedSince, since);
  assert.equal(store.db.prepare('SELECT complete, finalized FROM usage_turn').get().complete, 0);
  assert.equal(store.db.prepare('SELECT turns_incomplete FROM usage_daily').get().turns_incomplete, 1);
  store.record(claude(), attribution);
  assert.equal(store.db.prepare('SELECT turns_reported FROM usage_daily').get().turns_reported, 1);
  assert.equal(store.db.prepare('SELECT turns_incomplete FROM usage_daily').get().turns_incomplete, 0);
});
test('a later batch appends to the same permanent archive without losing earlier records', (t) => {
  const store = fixture(t);
  store.record({ ...claude('one'), completed_at: '2026-10-23T01:00:00Z' }, attribution);
  store.archive();
  store.record({ ...claude('two'), completed_at: '2026-10-23T02:00:00Z' }, attribution);
  store.archive();
  const manifest = store.db.prepare('SELECT * FROM usage_archive_file').get();
  assert.equal(manifest.row_count, 2);
  assert.equal(gunzipSync(readFileSync(manifest.path)).toString().trim().split('\n').length, 2);
  assert.equal(store.db.prepare('SELECT turns_reported FROM usage_daily').get().turns_reported, 2);
});
