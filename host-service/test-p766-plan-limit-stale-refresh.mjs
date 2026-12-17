import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanLimitService } from './plan-limit-service.mjs';

const grok = (percent) => ({ creditUsagePercent: percent });

test('first read waits; an expired good result is answered at once and one read runs in the background', async () => {
  let now = 0, calls = 0, release;
  const service = new PlanLimitService({ wait: async () => {}, clock: () => now,
    readers: { xai: () => { calls++; return new Promise((r) => { release = r; }); } } });
  const first = service.get('xai');
  await Promise.resolve();
  assert.equal(calls, 1);
  release(grok(42));
  const firstResult = await first;
  assert.equal(firstResult.windows[0].used_percent, 42);
  assert.equal(firstResult.refreshing, undefined);

  now = 60_000;
  const stale = await service.get('xai');
  assert.equal(stale.refreshing, true);
  assert.equal(stale.windows[0].used_percent, 42);
  assert.equal(stale.fetched_at, firstResult.fetched_at);
  // More readers while the background read runs: the same answer, no second read.
  const again = await service.get('xai');
  assert.equal(again.refreshing, true);
  const waiting = service.get('xai', { wait: true });
  await Promise.resolve();
  assert.equal(calls, 2);
  release(grok(55));
  const fresh = await waiting;
  assert.equal(fresh.windows[0].used_percent, 55);
  assert.equal(fresh.refreshing, undefined);
  assert.equal((await service.get('xai')).windows[0].used_percent, 55);
  assert.equal(calls, 2);
});

test('an expired failure is waited for as before (error answers unchanged)', async () => {
  let now = 0, calls = 0;
  const service = new PlanLimitService({ wait: async () => {}, clock: () => now,
    readers: { xai: async () => { calls++; throw Object.assign(new Error('x'), { code: 'provider_unavailable' }); } } });
  const failed = await service.get('xai');
  assert.equal(failed.reason, 'provider_unavailable');
  now = failed.backoff_ms;
  const next = await service.get('xai');
  assert.equal(next.refreshing, undefined);
  assert.equal(next.reason, 'provider_unavailable');
  assert.equal(calls, 2);
});

test('an expired saved snapshot is kept at start and answered at once', async () => {
  let release, calls = 0;
  const saved = { provider: 'xai', status: 'available', reason: null, windows: [{ label: 'Billing period', used_percent: 30 }],
    source: 'quota_read', fetched_at: '2026-12-06T00:00:00.000Z', next_refresh_at: '2026-12-06T00:01:00.000Z', backoff_ms: 0 };
  const service = new PlanLimitService({ wait: async () => {}, clock: () => Date.parse('2026-12-06T05:00:00Z'),
    loadSnapshot: (provider) => (provider === 'xai' ? saved : null),
    readers: { xai: () => { calls++; return new Promise((r) => { release = r; }); } } });
  const answer = await service.get('xai');
  assert.equal(answer.refreshing, true);
  assert.equal(answer.windows[0].used_percent, 30);
  assert.equal(calls, 1);
  release(grok(31));
  assert.equal((await service.get('xai', { wait: true })).windows[0].used_percent, 31);
});
