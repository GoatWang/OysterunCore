// P389: background -> outage -> foreground with the real matrix-js-sdk sync
// loop. In the background iOS suspends the page during the sync cache write to
// IndexedDB and that write never finishes. Without the fix the loop waits for
// it forever (no sync request, no error); with the store wrapped by the Chat
// page's sync loop probe, the loop goes on and the new message arrives.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createClient, MemoryStore } from 'matrix-js-sdk';

import { createMatrixSyncLoopProbe } from '../../connectivity/matrix-sync-loop-probe.mjs';

const ROOM_ID = '!r:p389';
const USER_ID = '@owner:p389';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The App's IndexedDB-backed store, reduced to what the loop awaits: save()
// writes the cache; once the page was suspended mid-write it never settles.
class SuspendableStore extends MemoryStore {
  suspended = false;
  saves = 0;
  wantsSave() {
    return this.suspended;
  }
  save() {
    this.saves += 1;
    return this.suspended ? new Promise(() => {}) : Promise.resolve();
  }
}

function host() {
  const state = { outage: false, syncs: 0, batch: 0, pending: [] };
  const json = (body) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchFn = async (input) => {
    const url = new URL(String(input));
    if (state.outage) throw new TypeError('Load failed');
    if (url.pathname.endsWith('/versions')) return json({ versions: ['v1.11'] });
    if (url.pathname.endsWith('/sync')) {
      state.syncs += 1;
      await sleep(5);
      state.batch += 1;
      const events = state.pending.splice(0);
      return json({
        next_batch: `s${state.batch}`,
        rooms: {
          join: {
            [ROOM_ID]: {
              timeline: { events, limited: false },
              state: { events: [] },
            },
          },
        },
      });
    }
    if (url.pathname.includes('/filter')) return json({ filter_id: 'f1' });
    if (url.pathname.includes('/pushrules')) return json({ global: {} });
    return json({});
  };
  const post = (body) =>
    state.pending.push({
      type: 'm.room.message',
      sender: '@codex:p389',
      event_id: `$${body.replace(/\W/g, '')}`,
      origin_server_ts: Date.now(),
      content: { msgtype: 'm.text', body },
    });
  return { state, fetchFn, post };
}

async function backgroundOutageForeground({ withProbe }) {
  const remote = host();
  const store = new SuspendableStore();
  const windowRef = {
    addEventListener() {},
    removeEventListener() {},
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (timer) => clearTimeout(timer),
  };
  const probe = withProbe
    ? createMatrixSyncLoopProbe({
        report: () => {},
        storeReleaseAfterMs: 50,
        windowRef,
        documentRef: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
      })
    : null;
  const mx = createClient({
    baseUrl: 'https://h-abcdefghijklmnop.tunnel.oysterun.com',
    userId: USER_ID,
    accessToken: 'p389',
    deviceId: 'P389',
    store: probe ? probe.wrapStore(store) : store,
    fetchFn: probe ? probe.wrapFetch(remote.fetchFn) : remote.fetchFn,
  });
  probe?.attach(mx);
  await mx.startClient({ lazyLoadMembers: true });
  await sleep(150);
  assert.ok(remote.state.syncs > 2, 'syncing before the background');

  // Background: the page is suspended during the sync cache write.
  store.suspended = true;
  await sleep(100);
  const syncsWhenSuspended = remote.state.syncs;
  // Short outage while in the background, then back to the foreground.
  remote.state.outage = true;
  await sleep(100);
  remote.state.outage = false;
  remote.post('P389 reply after foreground');
  const foregroundAt = Date.now();
  const deadline = foregroundAt + 10_000;
  let seen = false;
  while (Date.now() < deadline && !seen) {
    await sleep(20);
    seen = Boolean(
      mx.getRoom(ROOM_ID)?.getLiveTimeline().getEvents().some((event) => event.getContent().body === 'P389 reply after foreground'),
    );
  }
  const result = {
    seen,
    seenAfterMs: Date.now() - foregroundAt,
    syncsAfterSuspend: remote.state.syncs - syncsWhenSuspended,
    syncState: mx.getSyncState(),
    saves: store.saves,
  };
  mx.stopClient();
  probe?.dispose();
  return result;
}

test('before the fix: the loop stops in the suspended cache write and the new message never arrives (10 s)', async () => {
  const result = await backgroundOutageForeground({ withProbe: false });
  assert.equal(result.seen, false);
  assert.ok(result.syncsAfterSuspend <= 1, `sync requests after the suspended write: ${result.syncsAfterSuspend}`);
  assert.equal(result.syncState, 'SYNCING', 'no error, no Reconnecting');
});

test('after the fix: the loop goes on after the suspended cache write and the new message arrives', async () => {
  const result = await backgroundOutageForeground({ withProbe: true });
  assert.equal(result.seen, true);
  assert.ok(result.syncsAfterSuspend >= 1, `sync requests after the suspended write: ${result.syncsAfterSuspend}`);
  assert.ok(result.seenAfterMs < 10_000, `arrived after ${result.seenAfterMs} ms`);
  assert.ok(result.saves >= 2, 'the store still receives later writes');
});
