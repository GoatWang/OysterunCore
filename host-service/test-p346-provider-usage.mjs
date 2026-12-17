// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAppServerSession } from './adapters/codex-app-server-adapter.mjs';
import { ClaudeCodeSession } from './adapters/claude-code-adapter.mjs';
import { GrokAcpSession } from './adapters/grok-acp-adapter.mjs';
import { runSchedulerDirectProviderCommand } from './scheduler-direct-provider-runner.mjs';
import { UsageStore } from './usage-store.mjs';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const claudeUsage = { inputTokens: 10, cachedReadTokens: 20, cachedWriteTokens: 30, outputTokens: 40, totalTokens: 100 };
function setup(t, Class, provider) {
  const root = mkdtempSync(join(tmpdir(), 'p346-provider-'));
  const store = new UsageStore({ dbPath: join(root, 'oysterun.sqlite'), timezone: 'UTC' });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const session = Object.create(Class.prototype); EventEmitter.call(session);
  Object.assign(session, { provider, providerSessionId: 'thread', threadId: 'thread', activeTurnId: 'turn',
    activePromptCount: 0, queue: [], options: {}, seenUpdates: new Set(), toolCallIds: new Set(), ready: true });
  const events = [];
  session.on('event', (event) => { events.push(event); if (event.type === 'usage.record') store.record(event, {
    session_id: 'executing', session_title: 'Fixture', model: 'fixture', agent_folder: root, source: 'chat', origin_session_id: 'sender',
  }); });
  return { session, events, store };
}
test('Codex reads tokenUsage notification, ignores foreign thread, and persists repeated cumulative usage once', (t) => {
  const { session, store } = setup(t, CodexAppServerSession, 'codex');
  const params = { threadId: 'thread', turnId: 'turn', tokenUsage: {
    total: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, reasoningOutputTokens: 5 },
    last: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, reasoningOutputTokens: 5 },
  } };
  session.handleNotification('thread/tokenUsage/updated', { ...params, threadId: 'foreign' });
  assert.equal(store.db.prepare('SELECT count(*) n FROM usage_turn').get().n, 0);
  session.handleNotification('thread/tokenUsage/updated', params);
  session.handleNotification('thread/tokenUsage/updated', params);
  const row = store.db.prepare('SELECT * FROM usage_turn').get();
  assert.equal(row.input_uncached, 20); assert.equal(row.cache_read, 80); assert.equal(row.output, 20);
  assert.equal(store.db.prepare('SELECT turns_reported FROM usage_daily').get().turns_reported, 1);
});
test('Claude late response after hand-off accounts against the earlier message once', async (t) => {
  const { session, store, events } = setup(t, ClaudeCodeSession, 'claude');
  let respond;
  session.rpc = { request: () => new Promise((resolve) => { respond = resolve; }) };
  session.releasePromptSlot = () => {}; session.drainPromptQueue = () => {};
  session.dispatchPrompt({ messageId: 'earlier', text: 'fixture' });
  session.activePromptState.completionEmitted = true;
  session.activePromptState = { messageId: 'next' };
  respond({ stopReason: 'end_turn', usage: claudeUsage }); await tick();
  const row = store.db.prepare('SELECT * FROM usage_turn').get();
  assert.equal(row.input_uncached, 10); assert.equal(row.complete, 1);
  assert.equal(JSON.parse(row.dedupe_key)[1], 'thread:earlier');
  assert.equal(events.filter((event) => event.type === 'turn.completed').length, 0);
});
test('Grok reads whole-prompt _meta.usage, never adds last-call sibling fields or private metadata', async (t) => {
  const { session, store } = setup(t, GrokAcpSession, 'xai');
  session.rpc = { request: async () => ({ stopReason: 'end_turn', _meta: {
    inputTokens: 9999, privateText: 'must not persist', usage: {
      inputTokens: 100, cachedReadTokens: 60, cacheCreationTokens: 10, outputTokens: 20,
      reasoningTokens: 5, totalTokens: 120, usageIsIncomplete: true,
    },
  } }) };
  session.send({ text: 'fixture', messageId: 'prompt' }); await tick();
  const row = store.db.prepare('SELECT * FROM usage_turn').get();
  assert.equal(row.input_uncached, 30); assert.equal(row.cache_read, 60); assert.equal(row.cache_write, 10);
  assert.equal(row.complete, 0); assert.doesNotMatch(JSON.stringify(row), /9999|privateText|must not persist/);
});
test('Grok without prompt totals records unknown, not last-call totals', async (t) => {
  const { session, store } = setup(t, GrokAcpSession, 'xai');
  session.rpc = { request: async () => ({ stopReason: 'end_turn', _meta: { inputTokens: 999, outputTokens: 100 } }) };
  session.send({ text: 'fixture', messageId: 'prompt' }); await tick();
  const row = store.db.prepare('SELECT * FROM usage_turn').get();
  assert.equal(row.input_uncached, null); assert.equal(row.output, null); assert.equal(row.complete, 0);
});
test('Scheduler Codex exec JSON is captured across chunks before output truncation', async () => {
  const events = [];
  const proc = new EventEmitter(); proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter();
  const result = runSchedulerDirectProviderCommand({ runtime: { provider: 'codex', model: 'fixture' }, cwd: tmpdir(), prompt: 'fixture',
    messageId: 'schedule-run', onUsage: (event) => events.push(event), spawnFn: () => {
      queueMicrotask(() => {
        proc.stdout.emit('data', '{"type":"turn.completed","usage":{"input_tokens":10,');
        proc.stdout.emit('data', '"cached_input_tokens":8,"output_tokens":2}}\n');
        proc.emit('close', 0, null);
      }); return proc;
    } });
  assert.equal((await result).ok, true);
  assert.equal(events.length, 1); assert.equal(events[0].usage.cached_input_tokens, 8);
  assert.equal(events[0].key, 'scheduler:schedule-run');
});
