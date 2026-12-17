// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

import { UsageStore } from './usage-store.mjs';
import { readUsageStatistics, USAGE_OTHER_MODEL_COLOR } from './usage-statistics.mjs';
import { ClaudeCodeSession, claudePromptModelUsages } from './adapters/claude-code-adapter.mjs';
import { CodexAppServerSession } from './adapters/codex-app-server-adapter.mjs';
import { GrokAcpSession, grokModelUsages } from './adapters/grok-acp-adapter.mjs';
import { codexTurnUsage, normalizeUsage } from './usage-normalization.mjs';

const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'p427-usage-'));
  const store = new UsageStore({ dbPath: join(root, 'oysterun.sqlite'), timezone: 'UTC',
    clock: () => new Date('2026-11-01T12:00:00Z') });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return store;
}
const attribution = { session_id: 'session', session_title: 'Model run', model: 'default',
  agent_folder: '/fixture', source: 'chat' };
const usage = (input, read = 0, write = 0, output = 0) => ({
  inputTokens: input, cachedReadTokens: read, cachedWriteTokens: write, outputTokens: output,
});

test('one turn can persist several real models while background usage adds no turn', (t) => {
  const store = fixture(t);
  store.record({ provider: 'claude', key: 'turn', usage: null, finalized: false }, attribution);
  const final = { provider: 'claude', key: 'turn', finalized: true, model_usages: [
    { model: 'claude-opus-5-5', usage: usage(10, 20, 30, 40) },
    { model: 'claude-haiku-5-5', usage: usage(1, 2, 3, 4) },
  ] };
  store.record(final, attribution);
  store.record(final, attribution);
  store.record({ provider: 'claude', key: 'background', finalized: true, turn_count: 0, model_usages: [
    { model: 'claude-haiku-5-5', usage: usage(5, 6, 7, 8) },
  ] }, attribution);
  store.record({ provider: 'claude', key: 'background-marker', usage: null,
    finalized: true, turn_count: 0 }, attribution);
  const rows = store.db.prepare('SELECT model, model_is_real, turn_count FROM usage_turn ORDER BY model, turn_count').all();
  assert.equal(rows.length, 4);
  assert.equal(rows.reduce((sum, row) => sum + row.turn_count, 0), 1);
  assert.equal(rows.filter((row) => row.model_is_real === 1).length, 3);
  assert.equal(rows.find((row) => row.model_is_real === 0)?.turn_count, 0);
  const result = readUsageStatistics(store);
  const item = result.providers[0].top[0];
  assert.equal(item.turns, 1);
  assert.deepEqual(item.models.map((model) => [model.model, model.total]), [
    ['claude-opus-5-5', 100], ['claude-haiku-5-5', 36],
  ]);
  assert.equal(item.total, item.models.reduce((sum, model) => sum + model.total, 0));
});

test('partial usage stays model-specific without adding parent turns', (t) => {
  const store = fixture(t);
  store.record({ provider: 'claude', key: 'incomplete', finalized: false, model_usages: [
    { model: 'claude-opus-5-5', usage: { inputTokens: 10 } },
    { model: 'claude-haiku-5-5', usage: { inputTokens: 5 } },
  ] }, attribution);
  const provider = readUsageStatistics(store).providers[0];
  assert.equal(provider.turns, 1);
  assert.equal(provider.incomplete, 2);
  assert.equal(provider.models.reduce((sum, model) => sum + model.incomplete, 0), 2);
});

test('archived multi-model turns reject both open and final replay without a placeholder', (t) => {
  const store = fixture(t);
  const event = { provider: 'claude', key: 'archived', completed_at: '2026-10-20T12:00:00Z',
    finalized: true, model_usages: [
      { model: 'claude-opus-5-5', usage: usage(10, 20, 30, 40) },
      { model: 'claude-haiku-5-5', usage: usage(1, 2, 3, 4) },
    ] };
  store.record(event, attribution);
  assert.equal(store.archive(new Date('2026-11-01T12:00:00Z')), 2);
  const archived = readUsageStatistics(store, { range: 'month', interval: 'day' }).providers[0].top[0];
  assert.equal(archived.turns, 1);
  assert.deepEqual(archived.models.map((model) => model.model), ['claude-opus-5-5', 'claude-haiku-5-5']);
  assert.equal(store.record({ provider: 'claude', key: 'archived', usage: null, finalized: false }, attribution), false);
  assert.equal(store.record(event, attribution), false);
  assert.equal(store.db.prepare('SELECT count(*) count FROM usage_turn').get().count, 0);
});

test('the additive schema migration preserves legacy daily usage as grey', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'p427-legacy-'));
  const dbPath = join(root, 'oysterun.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE limit_snapshot (provider TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE usage_turn (usage_id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE,
      completed_at_utc TEXT NOT NULL, local_day TEXT NOT NULL, local_hour INTEGER NOT NULL, tz TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT, session_id TEXT, session_title TEXT, schedule_id TEXT, schedule_name TEXT,
      run_id TEXT, work_kind TEXT NOT NULL, work_id TEXT NOT NULL, agent_folder TEXT, source TEXT NOT NULL,
      origin_session_id TEXT, input_uncached INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER,
      reasoning INTEGER, provider_total INTEGER, complete INTEGER NOT NULL, raw_usage TEXT NOT NULL,
      adapter_version TEXT, normalize_version INTEGER NOT NULL, provider_state TEXT, finalized INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE usage_daily (bucket_key TEXT PRIMARY KEY, local_day TEXT NOT NULL, tz TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT, work_kind TEXT NOT NULL, work_id TEXT NOT NULL, agent_folder TEXT,
      source TEXT NOT NULL, session_title TEXT, schedule_name TEXT, input_uncached INTEGER, cache_read INTEGER,
      cache_write INTEGER, output INTEGER, reasoning INTEGER, turns_reported INTEGER NOT NULL,
      turns_incomplete INTEGER NOT NULL, first_at TEXT NOT NULL, last_at TEXT NOT NULL, known_counts TEXT NOT NULL);
    CREATE TABLE usage_archived_identity (dedupe_key TEXT PRIMARY KEY);
    CREATE TABLE usage_archive_file (local_day TEXT PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL,
      row_count INTEGER NOT NULL, committed_at TEXT NOT NULL);
    INSERT INTO usage_meta VALUES ('recording_started_at', '2026-10-01T00:00:00.000Z');
    INSERT INTO usage_daily VALUES ('legacy-key', '2026-11-01', 'UTC', 'claude', 'default', 'session',
      'legacy', '/fixture', 'chat', 'Legacy', NULL, 100, 0, 0, 0, 0, 1, 0,
      '2026-11-01T01:00:00.000Z', '2026-11-01T01:00:00.000Z',
      '{"input_uncached":1,"cache_read":1,"cache_write":1,"output":1,"reasoning":1}');
  `);
  db.close();
  let store = new UsageStore({ dbPath, timezone: 'UTC', clock: () => new Date('2026-11-01T12:00:00Z') });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const legacy = store.db.prepare("SELECT * FROM usage_daily WHERE model='default'").get();
  assert.equal(legacy.model_is_real, 0);
  assert.notEqual(legacy.bucket_key, 'legacy-key');
  const model = readUsageStatistics(store, { range: 'week', interval: 'day' }).providers[0].models[0];
  assert.equal(model.model, 'default');
  assert.equal(model.color, USAGE_OTHER_MODEL_COLOR);
  store.close();
  const partial = new Database(dbPath);
  partial.prepare("UPDATE usage_daily SET bucket_key='partial-migration-key'").run();
  partial.close();
  store = new UsageStore({ dbPath, timezone: 'UTC', clock: () => new Date('2026-11-01T12:00:00Z') });
  assert.notEqual(store.db.prepare("SELECT bucket_key FROM usage_daily WHERE model='default'").get().bucket_key,
    'partial-migration-key');
});

test('all-time ranking colors only real models and folds legacy names into grey', (t) => {
  const store = fixture(t);
  const put = (provider, key, model, amount, model_is_real = true) => store.record({
    provider, key, model, model_is_real, finalized: true, usage: usage(amount, 0, 0, 0),
  }, { ...attribution, session_id: key, session_title: key, model });
  put('claude', 'c1', 'claude-opus-5-5', 500);
  put('claude', 'c2', 'claude-sonnet-5-5', 300);
  put('codex', 'x1', 'gpt-6.1-sol', 600);
  put('codex', 'x2', 'gpt-5.6-terra', 400);
  put('codex', 'x3', 'gpt-5.6-luna', 100);
  put('xai', 'g1', 'grok-4.7-build', 200);
  put('xai', 'g2', 'grok-4.7-fast', 150);
  put('claude', 'legacy', 'default', 10_000, false);
  const result = readUsageStatistics(store);
  const models = result.providers.flatMap((provider) => provider.models.map((model) => [provider.provider, model]));
  const byName = Object.fromEntries(models.map(([, model]) => [model.model, model]));
  assert.equal(byName['claude-opus-5-5'].color, '#b96335');
  assert.equal(byName['gpt-6.1-sol'].color, '#2f74c0');
  assert.equal(byName['grok-4.7-build'].color, '#2b9069');
  assert.equal(byName['gpt-5.6-terra'].color, '#eda100');
  assert.equal(byName['claude-sonnet-5-5'].color, '#e87ba4');
  assert.equal(byName['grok-4.7-fast'].color, '#6250d6');
  assert.equal(byName['gpt-5.6-luna'].color, USAGE_OTHER_MODEL_COLOR);
  assert.equal(byName.default.color, USAGE_OTHER_MODEL_COLOR);
});

test('Claude and Grok extract provider-reported model breakdowns', () => {
  assert.deepEqual(claudePromptModelUsages({ _meta: { quota: { model_usage: [
    { model: 'claude-opus-5-5', token_count: usage(1, 2, 3, 4) },
  ] } } })[0], { model: 'claude-opus-5-5', usage: usage(1, 2, 3, 4), model_is_real: true });
  assert.deepEqual(grokModelUsages({ modelUsage: { 'grok-4.7-build': usage(4, 3, 2, 1) } })[0],
    { model: 'grok-4.7-build', usage: usage(4, 3, 2, 1), model_is_real: true });
});

test('Codex cache-write usage is retained and removed from uncached input', () => {
  const tokenUsage = {
    total: { inputTokens: 100, cachedInputTokens: 70, cacheWriteInputTokens: 10, outputTokens: 20, totalTokens: 120 },
    last: { inputTokens: 100, cachedInputTokens: 70, cacheWriteInputTokens: 10, outputTokens: 20, totalTokens: 120 },
  };
  const normalized = normalizeUsage('codex', codexTurnUsage(tokenUsage).usage);
  assert.deepEqual([normalized.input_uncached, normalized.cache_read, normalized.cache_write, normalized.output],
    [20, 70, 10, 20]);
  assert.equal(normalized.complete, true);
});

test('Claude cumulative raw results record only background deltas after the baseline', () => {
  const session = Object.create(ClaudeCodeSession.prototype);
  EventEmitter.call(session);
  Object.assign(session, { provider: 'claude', providerSessionId: 'provider', activePromptState: null });
  const events = [];
  session.on('event', (event) => events.push(event));
  const sdk = (uuid, origin, input) => ({ sessionId: 'provider', message: { type: 'result', uuid,
    origin: { kind: origin }, ...(origin === 'human' ? { user_message_uuids: ['user'] } : {}),
    modelUsage: { 'claude-opus-5-5': { inputTokens: input, outputTokens: 2,
      cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } } } });
  session.handleClaudeSdkMessage(sdk('baseline', 'human', 10));
  session.handleClaudeSdkMessage({ ...sdk('background', 'task-notification', 15),
    message: { ...sdk('background', 'task-notification', 15).message, user_message_uuids: ['stale-user'] } });
  const usageEvents = events.filter((entry) => entry.type === 'usage.record');
  assert.equal(usageEvents[0].key, 'background:background');
  assert.equal(usageEvents[0].turn_count, 0);
  assert.equal(usageEvents[0].model_usages[0].usage.inputTokens, 5);

  session.activePromptState = { requestId: 'waiting' };
  session.handleClaudeSdkMessage({ ...sdk('prompt-result', 'task-notification', 20),
    message: { ...sdk('prompt-result', 'task-notification', 20).message, user_message_uuids: ['current-user'] } });
  assert.equal(events.filter((entry) => entry.type === 'usage.record').length, 1);
});

test('Codex child usage reads its model once, verifies parent, and adds no parent turn', async () => {
  const session = Object.create(CodexAppServerSession.prototype);
  EventEmitter.call(session);
  let reads = 0;
  Object.assign(session, { provider: 'codex', threadId: 'parent', model: 'gpt-6.1-sol',
    request: async (method, params) => { reads += 1; assert.equal(method, 'thread/read');
      return { thread: { id: params.threadId, parentThreadId: 'parent', model: 'gpt-5.6-terra' } }; } });
  const events = [];
  session.on('event', (event) => events.push(event));
  const params = { threadId: 'child', turnId: 'turn', tokenUsage: {
    total: { inputTokens: 10, cachedInputTokens: 8, cacheWriteInputTokens: 1, outputTokens: 2 },
    last: { inputTokens: 10, cachedInputTokens: 8, cacheWriteInputTokens: 1, outputTokens: 2 },
  } };
  session.handleNotification('thread/tokenUsage/updated', params);
  session.handleNotification('thread/tokenUsage/updated', params);
  await tick();
  const usageEvents = events.filter((event) => event.type === 'usage.record');
  assert.equal(reads, 1);
  assert.equal(usageEvents.length, 2);
  assert.ok(usageEvents.every((event) => event.model === 'gpt-5.6-terra' && event.turn_count === 0));
});

test('Grok subagent completion is recorded against the opening Session without another turn', () => {
  const session = Object.create(GrokAcpSession.prototype);
  EventEmitter.call(session);
  Object.assign(session, { provider: 'xai', providerSessionId: 'parent', activePromptState: { completed: false } });
  const events = [];
  session.on('event', (event) => events.push(event));
  session.handleNotification({ method: '_x.ai/session_notification', params: { sessionId: 'child', update: {
    sessionUpdate: 'turn_completed', prompt_id: 'turn', usage: {
      modelUsage: { 'grok-4.7-build': usage(10, 8, 0, 2) },
    },
  } } });
  const event = events.find((entry) => entry.type === 'usage.record');
  assert.equal(event.key, 'subagent:child:turn');
  assert.equal(event.turn_count, 0);
  assert.equal(event.model_usages[0].model, 'grok-4.7-build');
});
