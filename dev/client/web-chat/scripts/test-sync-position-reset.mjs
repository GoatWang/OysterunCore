// Owner 2026-11-08 (A): a saved sync position beyond the Host's stream triggers one reset.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSyncPositionReset, isSyncPositionBeyondStream } from '../src/client/syncPositionReset.mjs';

const beyond = { errcode: 'M_INVALID_PARAM', error: 'Route C Matrix storage since checkpoint token is beyond the current stream checkpoint.' };
const syncUrl = 'https://h.invalid/_matrix/client/v3/sync?since=routec_s115&timeout=30000';
const answer = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('only a since position beyond the stream on /sync qualifies', () => {
  assert.equal(isSyncPositionBeyondStream({ url: syncUrl, status: 400, body: beyond }), true);
  assert.equal(isSyncPositionBeyondStream({ url: 'https://h.invalid/_matrix/client/v3/sync', status: 400, body: beyond }), false, 'no since');
  assert.equal(isSyncPositionBeyondStream({ url: syncUrl, status: 400, body: { errcode: 'M_INVALID_PARAM', error: 'filter id is not recognized' } }), false);
  assert.equal(isSyncPositionBeyondStream({ url: syncUrl, status: 401, body: beyond }), false);
  assert.equal(isSyncPositionBeyondStream({ url: 'https://h.invalid/_matrix/client/v3/rooms/x/messages?since=routec_s1', status: 400, body: beyond }), false);
});

test('the first matching answer resets once; later answers in the tab do not', async () => {
  let resets = 0;
  const reset = createSyncPositionReset({ storageKey: 'k', storage: memory(), reset: async () => { resets += 1; } });
  const fetchFn = reset.wrapFetch(answer(400, beyond));
  const first = await fetchFn(syncUrl);
  assert.equal(first.status, 400, 'the answer still reaches the client');
  await fetchFn(syncUrl);
  await fetchFn(syncUrl);
  assert.equal(resets, 1);
});

test('a reloaded page that hits it again within the guard does not reset again', async () => {
  const storage = memory();
  let resets = 0;
  let clock = 1_000_000;
  const make = () => createSyncPositionReset({ storageKey: 'k', storage, now: () => clock, reset: async () => { resets += 1; } });
  await make().wrapFetch(answer(400, beyond))(syncUrl);
  clock += 30_000;
  await make().wrapFetch(answer(400, beyond))(syncUrl);
  assert.equal(resets, 1, 'no loop within two minutes');
  clock += 120_000;
  await make().wrapFetch(answer(400, beyond))(syncUrl);
  assert.equal(resets, 2, 'a later restore can reset again');
});

test('other answers pass through untouched', async () => {
  let resets = 0;
  const reset = createSyncPositionReset({ storageKey: 'k', storage: memory(), reset: async () => { resets += 1; } });
  assert.equal((await reset.wrapFetch(answer(200, { next_batch: 'routec_s3' }))(syncUrl)).status, 200);
  assert.equal((await reset.wrapFetch(answer(400, { errcode: 'M_INVALID_PARAM', error: 'other' }))(syncUrl)).status, 400);
  assert.equal(resets, 0);
});
