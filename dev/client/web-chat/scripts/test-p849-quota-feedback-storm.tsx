#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// ROUND_20261219 Case 1 c-17 R-03 E3 (P849 §2.3) deterministic offline controls:
// 1. Reproduces and verifies fix for the infinite recursive POST /notifications/history
//    429 storm (observed 4,296 requests in 19.2s in Review 5) with a strict safety cap.
// 2. Verifies single visible P449 deduped shell notice + local notification history retention.
// 3. Verifies unrelated history, ordinary 429s, scoped site 429s (X-Oysterun-Relay-Limit: site),
//    recovery-exempt /auth/status+/health non-clearing, and real quota recovery paths.
// 4. Verifies background feeds (/sessions/collection/stream, /notifications/*),
//    /session/snapshot polling, /_matrix/client/v3/sync, and periodic pollers park cleanly
//    on confirmed Oysterun quota (0 post-limit storm retries) and resume on recovery.

const here = dirname(fileURLToPath(import.meta.url));
const webChatRoot = resolve(here, '..');

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'https://h-c17e3host0001.tunnel.oysterun.com/app/sessions/s1/chat',
  pretendToBeVisual: true,
});
Object.assign(dom.window, { setTimeout, clearTimeout });
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;
globals.CustomEvent = dom.window.CustomEvent;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

const STORM_CAP = 25;

type FetchRec = {
  method: string;
  pathname: string;
  search: string;
  body: Record<string, unknown> | null;
};

let fetchLog: FetchRec[] = [];
let historyPostCount = 0;
let quotaMode: 'ok' | 'oysterun_429' | 'plain_429' | 'site_429' = 'ok';
let heldFetchResponses: Array<{
  pathname: string;
  resolve: (res: Response) => void;
}> = [];
let holdNextPathname: string | null = null;

const makeRelayQuotaResponse = (bucket: 'oysterun' | 'site') =>
  new Response('<html><body>Traffic limit reached</body></html>', {
    status: 429,
    headers: {
      'Content-Type': 'text/html',
      'X-Oysterun-Relay-Limit': bucket,
      'X-Oysterun-Relay-Host': 'h-c17e3host0001.tunnel.oysterun.com',
    },
  });

const origFetch = globalThis.fetch;
const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlStr =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlStr, 'https://h-c17e3host0001.tunnel.oysterun.com');
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  let body: Record<string, unknown> | null = null;
  if (typeof init?.body === 'string' && init.body.trim()) {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = null;
    }
  }
  fetchLog.push({ method, pathname: parsed.pathname, search: parsed.search, body });

  if (holdNextPathname && parsed.pathname === holdNextPathname) {
    holdNextPathname = null;
    return await new Promise<Response>((resolveHeld) => {
      heldFetchResponses.push({ pathname: parsed.pathname, resolve: resolveHeld });
    });
  }

  // Recovery-exempt HAProxy routes still return 200/202 under E3 relay_quota.
  if (parsed.pathname === '/health') {
    return new Response(JSON.stringify({ ok: true, status: 'ok' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (parsed.pathname === '/auth/status') {
    return new Response(JSON.stringify({ authenticated: true, user: 'admin' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (parsed.pathname === '/connectivity/webrtc/diagnostic') {
    return new Response(JSON.stringify({ accepted: true }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (parsed.pathname === '/notifications/history' && method === 'POST') {
    historyPostCount += 1;
    // Hard safety cap so pre-fix RED reproduction terminates deterministically instead of looping forever.
    if (historyPostCount >= STORM_CAP && quotaMode === 'oysterun_429') {
      return new Response(JSON.stringify({ status: 'storm_cap_tripped', items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  if (quotaMode === 'oysterun_429') {
    return makeRelayQuotaResponse('oysterun');
  }
  if (quotaMode === 'site_429') {
    return makeRelayQuotaResponse('site');
  }
  if (quotaMode === 'plain_429') {
    return new Response(JSON.stringify({ error: 'Too many requests' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (parsed.pathname === '/notifications/history' && method === 'POST') {
    return new Response(
      JSON.stringify({
        status: 'notification_recorded',
        items: [
          {
            id: String(body?.id || 'srv-1'),
            tone: body?.error ? 'error' : 'notice',
            title: body?.title ?? null,
            message: String(body?.message || ''),
            dedupe_key: body?.dedupe_key ?? null,
            created_at: String(body?.created_at || new Date().toISOString()),
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (parsed.pathname === '/notifications/history' && method === 'GET') {
    return new Response(JSON.stringify({ status: 'notification_history', items: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(
    JSON.stringify({
      ok: true,
      sessions: [],
      rows: [],
      previews: {},
      revision: 1,
      provider_lifecycle: { phase: 'idle' },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
};

globals.fetch = mockFetch;
dom.window.fetch = mockFetch;
dom.window.localStorage.setItem('oysterun_token', 'tok-c17-e3-quota-test');

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');

const trafficLimit = await import('../src/oysterun/oysterunTrafficLimit');
const shellNotice = await import('../src/oysterun/OysterunShellNotice');
const historyMod = await import('../src/oysterun/OysterunNotificationHistory');
const hostClient = await import('../src/oysterun/OysterunHostClient');
const { createHostNotificationFeedController } = await import(
  '../../web/src/host-notification-feed.mjs'
);

const flush = async (n = 30) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

// Mount real OysterunShellNoticeRegion so we assert real rendered P449 UI notice deduplication.
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);
await act(async () => {
  root.render(
    React.createElement(shellNotice.OysterunShellNoticeRegion, {
      className: 'oysterun-shell-notice',
      errorClassName: 'oysterun-shell-notice-error',
    })
  );
});
await flush(10);

try {
  // ── T1: Baseline unrelated notice BEFORE quota still posts to /notifications/history once.
  quotaMode = 'ok';
  fetchLog = [];
  historyPostCount = 0;
  shellNotice.showOysterunShellNotice('Saved Website settings.', {
    dedupeKey: 'notice:c17-e3-unrelated-before',
  });
  await flush(20);
  assert.equal(
    historyPostCount,
    1,
    'T1: unrelated notice before quota must still sync once to POST /notifications/history'
  );

  // ── T2: Confirmed E3 Oysterun traffic limit (429 + X-Oysterun-Relay-Limit: oysterun)
  //        MUST NOT enter recursive POST /notifications/history storm (0 POSTs!),
  //        MUST display exactly 1 deduped pink P449 notice, and MUST retain a local history entry.
  quotaMode = 'oysterun_429';
  fetchLog = [];
  historyPostCount = 0;

  let caught: unknown = null;
  try {
    await hostClient.requestOysterunSessionSurface('/sessions/collection');
  } catch (err) {
    caught = err;
  }
  await flush(40);

  assert.equal(
    trafficLimit.isOysterunTrafficLimitError(caught),
    true,
    'T2: confirmed 429 X-Oysterun-Relay-Limit: oysterun must throw OysterunTrafficLimitError'
  );
  assert.equal(
    historyPostCount,
    0,
    `T2: confirmed Oysterun quota MUST trigger 0 POST /notifications/history writes (got ${historyPostCount})`
  );

  // Repeated 429s on multiple data paths must keep 0 POST /notifications/history writes and 1 visible notice.
  for (let i = 0; i < 10; i += 1) {
    try {
      await hostClient.requestOysterunSessionSurface('/session/snapshot?session_id=s1');
    } catch {
      // expected OysterunTrafficLimitError
    }
  }
  await flush(30);
  assert.equal(
    historyPostCount,
    0,
    `T2: repeated confirmed quota 429s must stay at 0 POST /notifications/history writes (got ${historyPostCount})`
  );

  const renderedNotices = document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]');
  assert.equal(renderedNotices.length, 1, 'T2: exactly 1 visible deduped P449 traffic-limit notice must be mounted');

  // Local notification history must still contain the traffic-limit notice (local_only) without firing GET /notifications/history.
  const histGetsBefore = fetchLog.filter((r) => r.pathname === '/notifications/history' && r.method === 'GET').length;
  const localHistory = await historyMod.readOysterunNotificationHistory();
  const histGetsAfter = fetchLog.filter((r) => r.pathname === '/notifications/history' && r.method === 'GET').length;
  assert.equal(
    histGetsAfter,
    histGetsBefore,
    'T2: readOysterunNotificationHistory under active confirmed quota must read local cache without doomed GET 429'
  );
  assert.ok(
    localHistory.some((item) => item.message.includes(trafficLimit.OYSTERUN_TRAFFIC_LIMIT_TITLE)),
    'T2: traffic-limit notice must remain recorded locally in notification history'
  );

  // Unrelated error notice fired while confirmed quota is active writes locally with 0 remote POST /notifications/history.
  shellNotice.showOysterunShellNotice('Local-only notice during quota.', {
    error: true,
    dedupeKey: 'err:c17-e3-during-quota',
  });
  await flush(20);
  assert.equal(
    historyPostCount,
    0,
    'T2: notices during active confirmed quota must not fire doomed POST /notifications/history'
  );

  // ── T3: Recovery-exempt 200/202 responses (/health, /auth/status, /connectivity/webrtc/diagnostic)
  //        MUST NOT clear confirmed quota state!
  assert.equal(
    typeof (trafficLimit as Record<string, unknown>).isOysterunTrafficLimitActive,
    'function',
    'T3: oysterunTrafficLimit must export isOysterunTrafficLimitActive'
  );
  const isTrafficLimitActive = (trafficLimit as { isOysterunTrafficLimitActive: () => boolean })
    .isOysterunTrafficLimitActive;
  assert.equal(isTrafficLimitActive(), true, 'T3: confirmed quota must be active');

  await hostClient.requestOysterunSessionSurface('/health');
  await hostClient.requestOysterunSessionSurface('/auth/status');
  await hostClient.requestOysterunSessionSurface('/connectivity/webrtc/diagnostic', {
    method: 'POST',
    body: '{}',
  });
  await flush(10);
  assert.equal(
    isTrafficLimitActive(),
    true,
    'T3: recovery-exempt /health, /auth/status, /connectivity/* 200/202 MUST NOT clear confirmed quota'
  );
  assert.equal(
    document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]').length,
    1,
    'T3: P449 traffic-limit notice must stay visible after /auth/status & /health 200'
  );

  // ── T4: Real recovery — when quota lifts and a gated Host data request returns 200 OK,
  //        confirmed quota clears, shell notice resolves, and subsequent unrelated notices resume syncing!
  let clearedCount = 0;
  const onCleared = () => {
    clearedCount += 1;
  };
  window.addEventListener('oysterun-traffic-limit-cleared', onCleared);
  quotaMode = 'ok';
  await hostClient.requestOysterunSessionSurface('/sessions/collection');
  await flush(20);
  window.removeEventListener('oysterun-traffic-limit-cleared', onCleared);

  assert.equal(isTrafficLimitActive(), false, 'T4: successful gated Host request must clear confirmed quota');
  assert.equal(clearedCount, 1, 'T4: clearing confirmed quota must emit oysterun-traffic-limit-cleared once');
  assert.equal(
    document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]').length,
    0,
    'T4: P449 traffic-limit notice must resolve on recovery'
  );

  historyPostCount = 0;
  shellNotice.showOysterunShellNotice('Recovered after quota.', {
    dedupeKey: 'notice:c17-e3-after-recovery',
  });
  await flush(20);
  assert.equal(
    historyPostCount,
    1,
    'T4: unrelated notice after quota recovery must resume syncing to POST /notifications/history'
  );

  // ── T5: Negative controls — ordinary 429 (no Relay header) and scoped site limit
  //        (X-Oysterun-Relay-Limit: site) MUST NOT activate Oysterun quota parking or suppress history!
  for (const negMode of ['plain_429', 'site_429'] as const) {
    quotaMode = negMode;
    let negErr: unknown = null;
    try {
      await hostClient.requestOysterunSessionSurface('/sessions/collection');
    } catch (err) {
      negErr = err;
    }
    await flush(15);
    assert.equal(
      trafficLimit.isOysterunTrafficLimitError(negErr),
      false,
      `T5 (${negMode}): must NOT be classified as Oysterun traffic limit`
    );
    assert.equal(
      isTrafficLimitActive(),
      false,
      `T5 (${negMode}): must NOT activate confirmed Oysterun quota state`
    );
    assert.equal(
      document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]').length,
      0,
      `T5 (${negMode}): must NOT show Oysterun traffic-limit shell notice`
    );
  }
  quotaMode = 'ok';
  historyPostCount = 0;
  shellNotice.showOysterunShellNotice('Notice after negative controls.', {
    dedupeKey: 'notice:c17-e3-after-neg',
  });
  await flush(15);
  assert.equal(historyPostCount, 1, 'T5: normal history sync unaffected after ordinary/site 429');

  // ── T6: Background feed reconnect controller stops cleanly on confirmed quota and resumes on clear
  //        (zero post-limit WS reconnects or /auth/status + /health probe loops).
  {
    const sockets: Array<{ close: () => void; onclose?: () => void; onopen?: () => void; readyState: number }> = [];
    const timers: Array<{ id: number; fn: () => void; cleared: boolean }> = [];
    let nextTimer = 1;
    let probeCalls = 0;

    class FakeWS {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 0;
      onopen?: () => void;
      onclose?: () => void;
      onerror?: () => void;
      onmessage?: () => void;
      constructor() {
        sockets.push(this);
      }
      close() {
        this.readyState = 3;
      }
    }

    const feed = createHostNotificationFeedController({
      pathname: '/sessions/collection/stream',
      payloadType: 'sessions.collection.changed',
      onPayload: () => undefined,
      WebSocketCtor: FakeWS,
      getLocation: () => ({ protocol: 'https:', host: 'h-c17e3host0001.tunnel.oysterun.com' }),
      setTimeoutImpl: (fn: () => void) => {
        const entry = { id: nextTimer++, fn, cleared: false };
        timers.push(entry);
        return entry.id;
      },
      clearTimeoutImpl: (id: number) => {
        const entry = timers.find((t) => t.id === id);
        if (entry) entry.cleared = true;
      },
      onBeforeReconnect: async () => {
        probeCalls += 1;
        return { action: 'reconnect' };
      },
      waitForManagedHostAvailability: async () => {
        probeCalls += 1;
        return true;
      },
    });

    const onQuota = () => feed.disconnect();
    const onClear = () => feed.connect();
    window.addEventListener(trafficLimit.OYSTERUN_TRAFFIC_LIMIT_EVENT, onQuota);
    window.addEventListener('oysterun-traffic-limit-cleared', onClear);

    feed.connect();
    assert.equal(sockets.length, 1);
    // Socket drops with 429 -> schedules reconnect, then confirmed quota event arrives.
    sockets[0].readyState = 3;
    sockets[0].onclose?.();
    await flush(10);

    quotaMode = 'oysterun_429';
    try {
      await hostClient.requestOysterunSessionSurface('/sessions/collection');
    } catch {
      // expected
    }
    await flush(15);

    const socketsAtPark = sockets.length;
    const probesAtPark = probeCalls;
    // Running all timers must execute ZERO reconnects and ZERO availability probes.
    for (const t of [...timers]) {
      if (!t.cleared) t.fn();
    }
    await flush(15);
    assert.equal(sockets.length, socketsAtPark, 'T6: parked feed must make 0 post-limit WS reconnects');
    assert.equal(probeCalls, probesAtPark, 'T6: parked feed must make 0 post-limit availability/auth probes');
    assert.equal(feed.status().enabled, false, 'T6: parked feed must be disconnected');

    // Recovery re-opens the feed cleanly.
    quotaMode = 'ok';
    await hostClient.requestOysterunSessionSurface('/sessions/collection');
    await flush(15);
    assert.equal(feed.status().enabled, true, 'T6: feed must reconnect on quota recovery');
    assert.equal(sockets.length, socketsAtPark + 1, 'T6: feed must open fresh WS on recovery');

    window.removeEventListener(trafficLimit.OYSTERUN_TRAFFIC_LIMIT_EVENT, onQuota);
    window.removeEventListener('oysterun-traffic-limit-cleared', onClear);
    feed.close();
  }

  // ── T7: Source wiring verification across all background retry surfaces observed in Review 5
  //        (collection stream, notification feeds, /session/snapshot poller, Matrix /sync, periodic pollers).
  {
    const hostClientSrc = readFileSync(join(webChatRoot, 'src/oysterun/OysterunHostClient.ts'), 'utf8');
    const webNotifSrc = readFileSync(join(webChatRoot, 'src/oysterun/OysterunWebNotifications.ts'), 'utf8');
    const lifecycleSrc = readFileSync(join(webChatRoot, 'src/oysterun/OysterunMessageLifecycleCache.ts'), 'utf8');
    const initMatrixSrc = readFileSync(join(webChatRoot, 'src/client/initMatrix.ts'), 'utf8');
    const providerUpdatesSrc = readFileSync(join(webChatRoot, 'src/oysterun/OysterunProviderUpdates.tsx'), 'utf8');
    const faviconSrc = readFileSync(join(webChatRoot, 'src/oysterun/OysterunUnreadFavicon.tsx'), 'utf8');

    assert.match(hostClientSrc, /OYSTERUN_TRAFFIC_LIMIT_EVENT/, 'T7: OysterunHostClient must park collection feed on confirmed quota');
    assert.match(hostClientSrc, /OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT/, 'T7: OysterunHostClient must resume collection feed on quota clear');
    assert.match(webNotifSrc, /OYSTERUN_TRAFFIC_LIMIT_EVENT/, 'T7: OysterunWebNotifications must park notification feeds on confirmed quota');
    assert.match(webNotifSrc, /OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT/, 'T7: OysterunWebNotifications must resume notification feeds on quota clear');
    assert.match(lifecycleSrc, /isOysterunTrafficLimitError/, 'T7: OysterunMessageLifecycleCache must stop /session/snapshot polling on confirmed quota');
    assert.match(lifecycleSrc, /OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT/, 'T7: OysterunMessageLifecycleCache must resume /session/snapshot polling on quota clear');
    assert.match(initMatrixSrc, /observeOysterunHostResponse/, 'T7: initMatrix must observe confirmed quota on /_matrix/client/v3/sync');
    assert.match(initMatrixSrc, /OYSTERUN_TRAFFIC_LIMIT_EVENT/, 'T7: initMatrix must pause Matrix sync clients on confirmed quota');
    assert.match(initMatrixSrc, /OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT/, 'T7: initMatrix must resume paused Matrix sync clients on quota clear');
    assert.match(providerUpdatesSrc, /isOysterunTrafficLimitActive/, 'T7: OysterunProviderUpdates must skip background 15s poll during confirmed quota');
    assert.match(faviconSrc, /isOysterunTrafficLimitActive/, 'T7: OysterunUnreadFavicon must skip background 5s poll during confirmed quota');
  }

  // ── T8: observeOysterunHostResponse (Matrix /_matrix/client/v3/sync path) enters confirmed
  //        quota on marked 429, ignores ordinary/site 429 and recovery-exempt 200s, and clears on gated 200.
  {
    const observe = (trafficLimit as {
      observeOysterunHostResponse: (res: Pick<Response, 'status' | 'headers'>, path: string) => boolean;
    }).observeOysterunHostResponse;
    assert.equal(typeof observe, 'function', 'T8: observeOysterunHostResponse must be exported');

    let matrixStopped = 0;
    let matrixResumed = 0;
    const onStop = () => { matrixStopped += 1; };
    const onResume = () => { matrixResumed += 1; };
    window.addEventListener(trafficLimit.OYSTERUN_TRAFFIC_LIMIT_EVENT, onStop);
    window.addEventListener('oysterun-traffic-limit-cleared', onResume);

    // Ordinary 429 and site 429 on /_matrix/client/v3/sync do NOT pause Matrix sync.
    assert.equal(observe(new Response('{}', { status: 429 }), '/_matrix/client/v3/sync?since=s1'), false);
    assert.equal(observe(makeRelayQuotaResponse('site'), '/_matrix/client/v3/sync?since=s1'), false);
    assert.equal(matrixStopped, 0);
    assert.equal(isTrafficLimitActive(), false);

    // Confirmed Oysterun 429 on /_matrix/client/v3/sync pauses Matrix sync and triggers 0 history POSTs.
    historyPostCount = 0;
    assert.equal(observe(makeRelayQuotaResponse('oysterun'), '/_matrix/client/v3/sync?since=s1'), true);
    await flush(20);
    assert.equal(isTrafficLimitActive(), true);
    assert.equal(matrixStopped, 1);
    assert.equal(historyPostCount, 0);

    // Background non-forced session metadata/decoration reads make 0 network requests while parked.
    const reqsBeforeBg = fetchLog.length;
    await hostClient.refreshOysterunSessionMetadata(false);
    await hostClient.refreshOysterunSessionDecoration();
    await flush(10);
    assert.equal(
      fetchLog.length,
      reqsBeforeBg,
      'T8: non-forced background session metadata/decoration reads must make 0 network calls while confirmed quota is active'
    );

    // Recovery-exempt 200 does not clear; gated /_matrix/client/v3/sync 200 clears and resumes.
    const beginReq = (trafficLimit as {
      beginOysterunTrafficLimitRequest?: (
        path: string,
        opts?: { transportKind?: string; cached?: boolean; staleScope?: boolean }
      ) => {
        setTransportKind: (kind: string | null | undefined) => void;
        snapshot: (overrides?: {
          transportKind?: string | null;
          cached?: boolean;
          staleScope?: boolean;
        }) => Record<string, unknown>;
      };
    }).beginOysterunTrafficLimitRequest;

    const exemptCtx1 = beginReq ? beginReq('/auth/status', { transportKind: 'bootstrap' }).snapshot() : undefined;
    const exemptCtx2 = beginReq ? beginReq('/health', { transportKind: 'bootstrap' }).snapshot() : undefined;
    (observe as (r: Pick<Response, 'status' | 'headers'>, p: string, c?: Record<string, unknown>) => boolean)(
      new Response('{}', { status: 200 }),
      '/auth/status',
      exemptCtx1
    );
    (observe as (r: Pick<Response, 'status' | 'headers'>, p: string, c?: Record<string, unknown>) => boolean)(
      new Response('{}', { status: 200 }),
      '/health',
      exemptCtx2
    );
    assert.equal(isTrafficLimitActive(), true);
    assert.equal(matrixResumed, 0);

    const freshSyncCtx = beginReq
      ? beginReq('/_matrix/client/v3/sync?since=s1', { transportKind: 'bootstrap' }).snapshot()
      : undefined;
    (observe as (r: Pick<Response, 'status' | 'headers'>, p: string, c?: Record<string, unknown>) => boolean)(
      new Response('{}', { status: 200 }),
      '/_matrix/client/v3/sync?since=s1',
      freshSyncCtx
    );
    await flush(10);
    assert.equal(isTrafficLimitActive(), false);
    assert.equal(matrixResumed, 1);

    window.removeEventListener(trafficLimit.OYSTERUN_TRAFFIC_LIMIT_EVENT, onStop);
    window.removeEventListener('oysterun-traffic-limit-cleared', onResume);
  }

  // ── T9 (Item 1): Delayed pre-quota HTTP 200 on real OysterunHostClient MUST NOT clear
  //        confirmed quota that activated while the request was already in flight.
  {
    quotaMode = 'ok';
    heldFetchResponses = [];
    holdNextPathname = '/sessions/collection';
    let clearedCount = 0;
    const onCleared = () => { clearedCount += 1; };
    window.addEventListener('oysterun-traffic-limit-cleared', onCleared);

    // 1. Start request A while quota is INACTIVE.
    const preQuotaPromise = hostClient.requestOysterunSessionSurface('/sessions/collection');
    await flush(10);
    assert.equal(heldFetchResponses.length, 1, 'T9: pre-quota request must be in flight');

    // 2. While request A is in flight, confirmed Oysterun quota activates on the Relay.
    quotaMode = 'oysterun_429';
    await assert.rejects(
      () => hostClient.requestOysterunSessionSurface('/sessions/s1/status'),
      (err: unknown) => trafficLimit.isOysterunTrafficLimitError(err)
    );
    await flush(10);
    assert.equal(isTrafficLimitActive(), true, 'T9: confirmed quota must be active');

    // 3. Delayed pre-quota request A now returns HTTP 200.
    heldFetchResponses.shift()!.resolve(
      new Response(JSON.stringify({ ok: true, sessions: [], rows: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await preQuotaPromise;
    await flush(10);

    assert.equal(
      isTrafficLimitActive(),
      true,
      'T9: delayed pre-quota 200 MUST NOT clear confirmed quota activated while it was in flight'
    );
    assert.equal(clearedCount, 0, 'T9: delayed pre-quota 200 MUST NOT emit quota-cleared event');

    // 4. Fresh post-quota gated request returning 200 on the affected Relay DOES clear quota.
    quotaMode = 'ok';
    await hostClient.requestOysterunSessionSurface('/sessions/collection');
    await flush(10);
    assert.equal(isTrafficLimitActive(), false, 'T9: fresh post-quota gated Relay 200 must clear quota');
    assert.equal(clearedCount, 1, 'T9: fresh post-quota recovery must emit quota-cleared once');

    window.removeEventListener('oysterun-traffic-limit-cleared', onCleared);
  }

  // ── T10 (Item 1): Non-proving responses MUST NOT clear confirmed quota:
  //        missing context (fail-closed), cached, WebRTC DataChannel, direct_host on Managed Relay,
  //        unrelated origin, --sites website origin, stale sign-in/scope, recovery-exempt paths.
  {
    const observe = (trafficLimit as {
      observeOysterunHostResponse: (
        res: Pick<Response, 'status' | 'headers'> & { url?: string },
        path: string,
        ctx?: Record<string, unknown>
      ) => boolean;
      beginOysterunTrafficLimitRequest?: (
        path: string,
        opts?: { transportKind?: string; cached?: boolean; staleScope?: boolean }
      ) => {
        snapshot: (overrides?: {
          transportKind?: string | null;
          cached?: boolean;
          staleScope?: boolean;
        }) => Record<string, unknown>;
      };
    }).observeOysterunHostResponse;
    const beginReq = (trafficLimit as {
      beginOysterunTrafficLimitRequest?: (
        path: string,
        opts?: { transportKind?: string; cached?: boolean; staleScope?: boolean }
      ) => {
        snapshot: (overrides?: {
          transportKind?: string | null;
          cached?: boolean;
          staleScope?: boolean;
        }) => Record<string, unknown>;
      };
    }).beginOysterunTrafficLimitRequest;

    // Activate confirmed quota on h-c17e3host0001.tunnel.oysterun.com via bootstrap Relay.
    const activateCtx = beginReq
      ? beginReq('/sessions/collection', { transportKind: 'bootstrap' }).snapshot()
      : undefined;
    observe(makeRelayQuotaResponse('oysterun'), '/sessions/collection', activateCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10: confirmed quota must be active');

    const ok200 = () => new Response(JSON.stringify({ ok: true }), { status: 200 });

    // (a) Fail-closed: bare call with NO request context MUST NOT clear quota.
    observe(ok200(), '/sessions/collection');
    assert.equal(isTrafficLimitActive(), true, 'T10a: call without fresh post-quota context must NOT clear quota');

    // (b) Cached response MUST NOT clear quota.
    const cachedCtx = beginReq
      ? beginReq('/_matrix/client/versions', { transportKind: 'bootstrap', cached: true }).snapshot()
      : undefined;
    observe(ok200(), '/_matrix/client/versions', cachedCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10b: cached response must NOT clear quota');

    // (c) WebRTC DataChannel 200 MUST NOT clear Relay HTTP quota.
    const webrtcCtx = beginReq
      ? beginReq('/sessions/collection', { transportKind: 'webrtc' }).snapshot()
      : undefined;
    observe(ok200(), '/sessions/collection', webrtcCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10c: WebRTC DataChannel 200 must NOT clear Relay HTTP quota');

    // (d) Direct LAN 200 MUST NOT clear Managed Relay quota.
    const directCtx = beginReq
      ? beginReq('/sessions/collection', { transportKind: 'direct_host' }).snapshot()
      : undefined;
    observe(ok200(), '/sessions/collection', directCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10d: direct_host 200 must NOT clear Managed Relay quota');

    // (e) Unrelated origin 200 MUST NOT clear quota for h-c17e3host0001.tunnel.oysterun.com.
    const otherOriginUrl = 'https://h-otherhost9999.tunnel.oysterun.com/sessions/collection';
    const otherOriginCtx = beginReq
      ? beginReq(otherOriginUrl, { transportKind: 'bootstrap' }).snapshot()
      : undefined;
    observe(ok200(), otherOriginUrl, otherOriginCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10e: unrelated Host origin 200 must NOT clear affected Relay quota');

    // (f) Website (--sites) origin 200 MUST NOT clear Oysterun Host Relay quota.
    const siteOriginUrl = 'https://h-c17e3host0001--sites.tunnel.oysterun.com/index.html';
    const siteOriginCtx = beginReq
      ? beginReq(siteOriginUrl, { transportKind: 'bootstrap' }).snapshot()
      : undefined;
    observe(ok200(), siteOriginUrl, siteOriginCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10f: --sites website origin 200 must NOT clear Host Relay quota');

    // (g) Stale sign-in / scope response MUST NOT clear quota.
    const staleScopeCtx = beginReq
      ? beginReq('/sessions/collection', { transportKind: 'bootstrap', staleScope: true }).snapshot()
      : undefined;
    observe(ok200(), '/sessions/collection', staleScopeCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10g: stale-scope/signed-out 200 must NOT clear quota');

    // (h) Redirected response whose response.url points to an unrelated origin MUST NOT clear quota.
    const redirectedCtx = beginReq
      ? beginReq('/sessions/collection', { transportKind: 'bootstrap' }).snapshot()
      : undefined;
    const redirectedResp = Object.assign(ok200(), {});
    Object.defineProperty(redirectedResp, 'url', { value: 'https://cloud.oysterun.com/sessions/collection' });
    observe(redirectedResp, '/sessions/collection', redirectedCtx);
    assert.equal(isTrafficLimitActive(), true, 'T10h: response redirected to unrelated origin must NOT clear quota');

    // (i) Stale sign-out race on real OysterunHostClient: start fresh request while quota active,
    //     sign out while in flight, 200 returns after sign-out -> MUST NOT clear quota.
    quotaMode = 'ok';
    heldFetchResponses = [];
    holdNextPathname = '/sessions/collection';
    const signOutRacePromise = hostClient.requestOysterunSessionSurface('/sessions/collection');
    await flush(10);
    assert.equal(heldFetchResponses.length, 1, 'T10i: request must be in flight');
    hostClient.setOysterunHostSignedIn(false);
    heldFetchResponses.shift()!.resolve(
      new Response(JSON.stringify({ ok: true, sessions: [], rows: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await signOutRacePromise;
    await flush(10);
    assert.equal(
      isTrafficLimitActive(),
      true,
      'T10i: response returning after sign-out must NOT clear confirmed quota'
    );

    // Cleanly recover via fresh post-quota signed-in gated Relay 200.
    // Re-sign-in clears quota (and re-activate to prove fresh post-quota observe clears cleanly).
    hostClient.setOysterunHostSignedIn(true);
    observe(makeRelayQuotaResponse('oysterun'), '/sessions/collection', activateCtx);
    assert.equal(isTrafficLimitActive(), true);
    const validCtx = beginReq
      ? beginReq('https://h-c17e3host0001.tunnel.oysterun.com/sessions/collection', {
          transportKind: 'bootstrap',
        }).snapshot()
      : undefined;
    observe(ok200(), 'https://h-c17e3host0001.tunnel.oysterun.com/sessions/collection', validCtx);
    assert.equal(
      isTrafficLimitActive(),
      false,
      'T10j: fresh post-quota gated Relay 200 on exact affected origin must clear quota'
    );
  }

  // ── T11 (Item 2): Executable real initMatrix.ts client lifecycle & fetchFn controls
  //        (beyond T7 regex): failed startup, never-started client, direct mx.stopClient(),
  //        logoutClient / clearCacheAndReload / retireClient while paused, deferred startClient
  //        retired before clear, valid exactly-once recovery, and real fetchFn cached/pre-quota/
  //        WebRTC/direct/unrelated-origin/retired-client non-clearing.
  {
    const req = createRequire(join(webChatRoot, 'package.json'));
    const esbuild = req('esbuild');
    const srcRoot = join(webChatRoot, 'src');
    const stubs: Record<string, string> = {
      'matrix-js-sdk': `
        export class IndexedDBStore {
          constructor(opts) { this.opts = opts; this.deleted = 0; this.saved = 0; }
          async startup() {
            if (globalThis.__t11FailNextStartup) {
              globalThis.__t11FailNextStartup = false;
              throw new Error('indexeddb_startup_failed');
            }
          }
          async save() { this.saved += 1; }
          async setSyncData() {}
          async deleteAllData() { this.deleted += 1; }
          setFilterIdByName() {}
          storeFilter() {}
        }
        export const Filter = { fromJson: (_u, id, def) => ({ id, def }) };
        export function createClient(opts) {
          const mx = {
            opts,
            store: opts.store,
            fetchFn: opts.fetchFn,
            startCount: 0,
            stopCount: 0,
            logoutCount: 0,
            clearStoresCount: 0,
            setMaxListeners() {},
            on() {},
            removeListener() {},
            getSafeUserId: () => opts.userId,
            async startClient() {
              this.startCount += 1;
              if (globalThis.__t11OnStartClient) await globalThis.__t11OnStartClient(this);
            },
            stopClient() { this.stopCount += 1; },
            async logout() { this.logoutCount += 1; },
            async clearStores() { this.clearStoresCount += 1; },
          };
          globalThis.__t11CreatedClients.push(mx);
          return mx;
        }
      `,
      'oysterun-device': `
        export const isOysterunNativeApp = () => false;
        export const getOysterunAppStartPageUrl = () => '/app/start';
      `,
      'sw-session': `export const pushSessionToSW = () => {};`,
      'nav-store': `export const clearNavToActivePathStore = () => {};`,
      'proof-fields': `export const recordMatrixClientInitProof = () => {};`,
      'managed-browser': `
        const transportKinds = new WeakMap();
        export const classifyManagedHostBrowserOrigin = () => ({ kind: 'managed_endpoint', managed_transport_enabled: true });
        export const recordManagedHostMatrixSyncDiagnostic = () => {};
        export const getManagedHostResponseTransportKind = (res) => (res && transportKinds.get(res)) || null;
        export async function managedHostFetch(input, init, options) {
          const result = await globalThis.__t11ManagedFetch(input, init, options);
          if (result && result.response) {
            if (result.transportKind) {
              transportKinds.set(result.response, result.transportKind);
              options?.onDispatch?.(result.transportKind);
            }
            return result.response;
          }
          return result;
        }
      `,
    };
    const entry = `
      import * as initMatrix from '${join(srcRoot, 'client/initMatrix.ts')}';
      import * as trafficLimit from '${join(srcRoot, 'oysterun/oysterunTrafficLimit.ts')}';
      export { initMatrix, trafficLimit };
    `;
    const built = await esbuild.build({
      stdin: { contents: entry, resolveDir: webChatRoot, loader: 'js' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      plugins: [
        {
          name: 't11-init-matrix-stubs',
          setup(build: {
            onResolve: (o: { filter: RegExp }, cb: (args: { path: string }) => unknown) => void;
            onLoad: (o: { filter: RegExp; namespace: string }, cb: (args: { path: string }) => unknown) => void;
          }) {
            const map: Array<[RegExp, string]> = [
              [/^matrix-js-sdk$/, 'matrix-js-sdk'],
              [/\/oysterun\/device\/OysterunDevice$/, 'oysterun-device'],
              [/\/sw-session$/, 'sw-session'],
              [/\/app\/state\/navToActivePath$/, 'nav-store'],
              [/\/oysterun\/OysterunProofFields$/, 'proof-fields'],
              [/\/connectivity\/managed-host-browser\.mjs$/, 'managed-browser'],
            ];
            build.onResolve({ filter: /.*/ }, (args) => {
              const hit = map.find(([re]) => re.test(args.path));
              return hit ? { path: hit[1], namespace: 'stub' } : undefined;
            });
            build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
              contents: stubs[args.path],
              loader: 'js',
            }));
          },
        },
      ],
    });

    // Provide a clean EventTarget window for T11 so logoutClient & clearCacheAndReload reload()
    // can be observed without mutating JSDOM's non-configurable window.location.
    let reloadCalls = 0;
    const origWindow = globals.window;
    const fakeReload = () => { reloadCalls += 1; };
    const t11EventTarget = new EventTarget();
    const t11Storage = new Map<string, string>();
    const t11LocalStorage = {
      getItem: (k: string) => t11Storage.get(k) ?? null,
      setItem: (k: string, v: string) => { t11Storage.set(k, String(v)); },
      removeItem: (k: string) => { t11Storage.delete(k); },
      clear: () => { t11Storage.clear(); },
    };
    const t11Window = {
      addEventListener: t11EventTarget.addEventListener.bind(t11EventTarget),
      removeEventListener: t11EventTarget.removeEventListener.bind(t11EventTarget),
      dispatchEvent: t11EventTarget.dispatchEvent.bind(t11EventTarget),
      location: {
        href: 'https://h-c17e3host0001.tunnel.oysterun.com/app/sessions/s1/chat',
        origin: 'https://h-c17e3host0001.tunnel.oysterun.com',
        protocol: 'https:',
        host: 'h-c17e3host0001.tunnel.oysterun.com',
        hostname: 'h-c17e3host0001.tunnel.oysterun.com',
        pathname: '/app/sessions/s1/chat',
        search: '',
        reload: fakeReload,
        replace: fakeReload,
      },
      localStorage: t11LocalStorage,
      sessionStorage: t11LocalStorage,
      indexedDB: { databases: async () => [], deleteDatabase: () => {} },
      setTimeout,
      clearTimeout,
    };
    const origCustomEvent = globals.CustomEvent;
    globals.CustomEvent = class<T = unknown> extends Event {
      detail: T | undefined;
      constructor(type: string, init?: { detail?: T }) {
        super(type);
        this.detail = init?.detail;
      }
    };
    globals.window = t11Window;
    globals.localStorage = t11LocalStorage;
    globals.global = globalThis;
    globals.indexedDB = t11Window.indexedDB;
    globals.__t11CreatedClients = [];
    globals.__t11FailNextStartup = false;
    globals.__t11OnStartClient = null;
    globals.__t11ManagedFetch = async () => ({
      response: new Response('{}', { status: 200 }),
      transportKind: 'bootstrap',
    });

    try {
      const t11Mod = await import(
        `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
      );
      const { initMatrix, trafficLimit: t11Limit } = t11Mod;

      const makeSession = (id: string) => ({
        baseUrl: 'https://h-c17e3host0001.tunnel.oysterun.com',
        accessToken: `tok-${id}`,
        userId: `@u-${id}:host`,
        deviceId: `DEV-${id}`,
      });
      const makeScope = (id: string) => ({
        hostSessionId: `sess-${id}`,
        matrixRoomId: `!room-${id}:host`,
      });
      const triggerQuota = () => {
        const ctx =
          typeof t11Limit.beginOysterunTrafficLimitRequest === 'function'
            ? t11Limit.beginOysterunTrafficLimitRequest('/_matrix/client/v3/sync', {
                transportKind: 'bootstrap',
              }).snapshot()
            : undefined;
        t11Limit.observeOysterunHostResponse(
          makeRelayQuotaResponse('oysterun'),
          '/_matrix/client/v3/sync',
          ctx
        );
      };
      const clearQuota = () => {
        t11Limit.clearOysterunTrafficLimitActive('t11_recovered');
      };

      // T11a: Failed IndexedDBStore.startup() during initClient -> NEVER paused or started on quota clear.
      globals.__t11FailNextStartup = true;
      await assert.rejects(
        () => initMatrix.initClient(makeSession('failed'), makeScope('failed')),
        /indexeddb_startup_failed/
      );
      const failedMx = (globals.__t11CreatedClients as Array<{ startCount: number; stopCount: number }>).at(-1)!;
      triggerQuota();
      clearQuota();
      await flush(10);
      assert.equal(failedMx.startCount, 0, 'T11a: failed-startup client MUST NEVER be started on quota clear');
      assert.equal(failedMx.stopCount, 0, 'T11a: failed-startup client MUST NOT be stopped by quota event');

      // T11b: Never-started client (initClient succeeded, startClient never called) -> NEVER started on quota clear.
      const neverStartedMx = await initMatrix.initClient(makeSession('never'), makeScope('never'));
      triggerQuota();
      clearQuota();
      await flush(10);
      assert.equal(neverStartedMx.startCount, 0, 'T11b: never-started client MUST NEVER be started on quota clear');

      // T11c: Deliberately stopped client via direct mx.stopClient() (ToolDetailLiveAdapter pattern) -> NEVER resumed.
      const directStopMx = await initMatrix.initClient(makeSession('directstop'), makeScope('directstop'));
      await initMatrix.startClient(directStopMx);
      assert.equal(directStopMx.startCount, 1);
      directStopMx.stopClient();
      assert.equal(directStopMx.stopCount, 1);
      triggerQuota();
      clearQuota();
      await flush(10);
      assert.equal(directStopMx.startCount, 1, 'T11c: deliberately stopped client MUST NEVER resume on quota clear');

      // T11d: Paused client -> logoutClient / clearCacheAndReload / retireClient while paused -> NEVER resumed.
      const logoutMx = await initMatrix.initClient(makeSession('logout'), makeScope('logout'));
      const resetMx = await initMatrix.initClient(makeSession('reset'), makeScope('reset'));
      const retireMx = await initMatrix.initClient(makeSession('retire'), makeScope('retire'));
      await initMatrix.startClient(logoutMx);
      await initMatrix.startClient(resetMx);
      await initMatrix.startClient(retireMx);
      triggerQuota();
      assert.equal(logoutMx.stopCount, 1);
      assert.equal(resetMx.stopCount, 1);
      assert.equal(retireMx.stopCount, 1);
      await initMatrix.logoutClient(logoutMx);
      await initMatrix.clearCacheAndReload(resetMx);
      initMatrix.retireClient(retireMx);
      assert.ok(reloadCalls >= 2);
      clearQuota();
      await flush(10);
      assert.equal(logoutMx.startCount, 1, 'T11d: logged-out client MUST NEVER resume on quota clear');
      assert.equal(resetMx.startCount, 1, 'T11d: cache-reset client MUST NEVER resume on quota clear');
      assert.equal(retireMx.startCount, 1, 'T11d: retired client MUST NEVER resume on quota clear');

      // T11e: Deferred startClient during active quota, then retired before clear -> NEVER started.
      triggerQuota();
      const deferredMx = await initMatrix.initClient(makeSession('deferred'), makeScope('deferred'));
      await initMatrix.startClient(deferredMx);
      assert.equal(deferredMx.startCount, 0, 'T11e: startClient while quota active must defer start');
      initMatrix.retireClient(deferredMx);
      clearQuota();
      await flush(10);
      assert.equal(deferredMx.startCount, 0, 'T11e: deferred client retired before clear MUST NEVER start');

      // T11f: Valid running client -> paused by quota -> duplicate cleared events -> recovers EXACTLY ONCE.
      const validMx = await initMatrix.initClient(makeSession('valid'), makeScope('valid'));
      await initMatrix.startClient(validMx);
      assert.equal(validMx.startCount, 1);
      triggerQuota();
      assert.equal(validMx.stopCount, 1, 'T11f: running client must pause on confirmed quota');
      clearQuota();
      // Dispatch an extra duplicate cleared event to confirm idempotent exactly-once recovery.
      t11Window.dispatchEvent(new CustomEvent(t11Limit.OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, { detail: { reason: 'dup' } }));
      await flush(10);
      assert.equal(validMx.startCount, 2, 'T11f: legitimately paused client must recover EXACTLY ONCE');

      // T11g: Real initClient fetchFn end-to-end (cached startup hit, pre-quota delayed 200,
      //       WebRTC 200, direct_host 200, unrelated/site origin 200, retired-client 200,
      //       and fresh post-quota bootstrap Relay 200).
      let versionsNetCalls = 0;
      let resolvePreQuotaSync: ((v: { response: Response; transportKind: string }) => void) | null = null;
      globals.__t11ManagedFetch = async (input: RequestInfo | URL) => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (u.includes('/_matrix/client/versions')) {
          versionsNetCalls += 1;
          return {
            response: new Response(JSON.stringify({ versions: ['v1.1'] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
            transportKind: 'bootstrap',
          };
        }
        if (u.includes('prequota=1')) {
          return await new Promise<{ response: Response; transportKind: string }>((r) => {
            resolvePreQuotaSync = r;
          });
        }
        if (u.includes('trigger=429')) {
          return { response: makeRelayQuotaResponse('oysterun'), transportKind: 'bootstrap' };
        }
        if (u.includes('via=webrtc')) {
          return { response: new Response('{}', { status: 200 }), transportKind: 'webrtc' };
        }
        if (u.includes('via=direct')) {
          return { response: new Response('{}', { status: 200 }), transportKind: 'direct_host' };
        }
        return { response: new Response('{}', { status: 200 }), transportKind: 'bootstrap' };
      };

      // Prime routeCPageStartupCache for /_matrix/client/versions before quota.
      await validMx.fetchFn('https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/versions');
      assert.equal(versionsNetCalls, 1, 'T11g: first /versions populates startup cache');

      // Start pre-quota /sync (in flight before quota activates).
      const preSyncPromise = validMx.fetchFn(
        'https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/v3/sync?prequota=1'
      );
      await flush(5);
      assert.ok(resolvePreQuotaSync, 'T11g: pre-quota /sync must be in flight');

      // Trigger confirmed quota via real fetchFn -> pauses validMx (stopCount: 1 -> 2).
      await validMx.fetchFn('https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/v3/sync?trigger=429');
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), true);
      assert.equal(validMx.stopCount, 2, 'T11g: live Matrix 429 must pause running client');

      // 1. Delayed pre-quota /sync resolves 200 -> MUST NOT clear quota or resume validMx.
      resolvePreQuotaSync!({ response: new Response('{}', { status: 200 }), transportKind: 'bootstrap' });
      await preSyncPromise;
      await flush(10);
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), true, 'T11g-1: delayed pre-quota Matrix 200 must NOT clear quota');
      assert.equal(validMx.startCount, 2, 'T11g-1: delayed pre-quota Matrix 200 must NOT resume client');

      // 2. Cached /_matrix/client/versions hit from routeCPageStartupCache -> MUST NOT clear quota or resume validMx.
      const cachedVersionsRes = await validMx.fetchFn('https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/versions');
      assert.equal(cachedVersionsRes.status, 200);
      assert.equal(versionsNetCalls, 1, 'T11g-2: second /versions must be served from startup cache');
      await flush(10);
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), true, 'T11g-2: cached /versions 200 must NOT clear quota');
      assert.equal(validMx.startCount, 2, 'T11g-2: cached /versions 200 must NOT resume client');

      // 3. WebRTC DataChannel 200 -> MUST NOT clear Relay quota or resume validMx.
      await validMx.fetchFn('https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/v3/sync?via=webrtc');
      await flush(10);
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), true, 'T11g-3: WebRTC Matrix 200 must NOT clear Relay quota');
      assert.equal(validMx.startCount, 2);

      // 4. Direct host 200 -> MUST NOT clear Managed Relay quota or resume validMx.
      await validMx.fetchFn('https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/v3/sync?via=direct');
      await flush(10);
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), true, 'T11g-4: direct_host Matrix 200 must NOT clear Managed Relay quota');
      assert.equal(validMx.startCount, 2);

      // 5. Unrelated origin & website (--sites) origin 200 -> MUST NOT clear quota.
      await validMx.fetchFn('https://h-other9999.tunnel.oysterun.com/_matrix/client/v3/sync');
      await validMx.fetchFn('https://h-c17e3host0001--sites.tunnel.oysterun.com/index.html');
      await flush(10);
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), true, 'T11g-5: unrelated/site origin 200 must NOT clear quota');
      assert.equal(validMx.startCount, 2);

      // 6. Fresh post-quota 200 on a RETIRED client's fetchFn -> MUST NOT clear quota or resume validMx.
      await retireMx.fetchFn('https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/v3/sync');
      await flush(10);
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), true, 'T11g-6: retired client 200 must NOT clear quota');
      assert.equal(validMx.startCount, 2);

      // 7. Fresh post-quota gated bootstrap Relay 200 on active validMx -> CLEARS quota and resumes EXACTLY ONCE!
      await validMx.fetchFn('https://h-c17e3host0001.tunnel.oysterun.com/_matrix/client/v3/sync?recovered=1');
      await flush(10);
      assert.equal(t11Limit.isOysterunTrafficLimitActive(), false, 'T11g-7: fresh post-quota Relay 200 must clear quota');
      assert.equal(validMx.startCount, 3, 'T11g-7: paused validMx must resume EXACTLY ONCE on valid recovery');
      assert.equal(logoutMx.startCount, 1);
      assert.equal(resetMx.startCount, 1);
      assert.equal(retireMx.startCount, 1);
      assert.equal(neverStartedMx.startCount, 0);
      assert.equal(failedMx.startCount, 0);

      initMatrix.retireClient(validMx);
    } finally {
      globals.window = origWindow;
      globals.localStorage = dom.window.localStorage;
      globals.CustomEvent = origCustomEvent;
    }
  }

  // ── T12c: Real OysterunHostClient + OysterunShellNotice + OysterunNotificationHistory
  //        sign-out / re-login / newer-quota late marked 429 (throwIfOysterunTrafficLimit consumer).
  //        Must have ZERO shared state, increase URL, feed stop, notice, history, or event effects
  //        while preserving the typed OysterunTrafficLimitError for the stale caller and active-scope handling.
  {
    const isTrafficLimitActive = trafficLimit.isOysterunTrafficLimitActive;
    const getHostUrl = trafficLimit.getOysterunTrafficLimitHostUrl;
    const clearTrafficLimit = trafficLimit.clearOysterunTrafficLimitActive;
    const makeMarked429ForHost = (hostHeader: string) =>
      new Response('<html><body>Traffic limit reached</body></html>', {
        status: 429,
        headers: {
          'Content-Type': 'text/html',
          'X-Oysterun-Relay-Limit': 'oysterun',
          'X-Oysterun-Relay-Host': hostHeader,
        },
      });

    // Ensure clean baseline before T12c
    hostClient.setOysterunHostSignedIn(true);
    clearTrafficLimit('t12c_setup');
    await flush(10);
    assert.equal(isTrafficLimitActive(), false, 'T12c setup: quota must start inactive');
    assert.equal(
      document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]').length,
      0,
      'T12c setup: no traffic-limit notice mounted'
    );

    let limitEvents = 0;
    const onLimitEvent = () => {
      limitEvents += 1;
    };
    window.addEventListener(trafficLimit.OYSTERUN_TRAFFIC_LIMIT_EVENT, onLimitEvent);
    try {
      // (1) Pre-sign-out request resolves with marked 429 WHILE signed out -> zero shared effects.
      quotaMode = 'ok';
      historyPostCount = 0;
      const hostUrlBeforeSignOut = getHostUrl();
      const historyBeforeSignOut = (await historyMod.readOysterunNotificationHistory()).length;
      heldFetchResponses = [];
      holdNextPathname = '/sessions/collection';
      const staleWhileSignedOut = hostClient.requestOysterunSessionSurface('/sessions/collection');
      await flush(10);
      assert.equal(heldFetchResponses.length, 1, 'T12c-1: request must be in flight');
      hostClient.setOysterunHostSignedIn(false);
      heldFetchResponses.shift()!.resolve(makeMarked429ForHost('h-staleold0001.tunnel.oysterun.com'));
      let staleErr1: unknown = null;
      try {
        await staleWhileSignedOut;
      } catch (err) {
        staleErr1 = err;
      }
      await flush(20);
      assert.equal(trafficLimit.isOysterunTrafficLimitError(staleErr1), true, 'T12c-1: stale caller must still receive typed OysterunTrafficLimitError');
      assert.equal((staleErr1 as { status?: number }).status, 429);
      assert.equal((staleErr1 as { hostUrl?: string }).hostUrl, 'https://h-staleold0001.tunnel.oysterun.com');
      assert.equal(isTrafficLimitActive(), false, 'T12c-1: late 429 while signed out must NOT activate quota');
      assert.equal(getHostUrl(), hostUrlBeforeSignOut, 'T12c-1: late 429 while signed out must NOT overwrite shared increase URL');
      assert.equal(limitEvents, 0, 'T12c-1: late 429 while signed out must NOT dispatch traffic-limit event');
      assert.equal(document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]').length, 0, 'T12c-1: must NOT show shell notice');
      assert.equal((await historyMod.readOysterunNotificationHistory()).length, historyBeforeSignOut, 'T12c-1: must NOT append notification history');
      assert.equal(historyPostCount, 0);

      // (2) Pre-sign-out request resolves with marked 429 AFTER re-login -> zero shared effects.
      hostClient.setOysterunHostSignedIn(true);
      await flush(10);
      const hostUrlBeforeRelogin = getHostUrl();
      const historyBeforeRelogin = (await historyMod.readOysterunNotificationHistory()).length;
      heldFetchResponses = [];
      holdNextPathname = '/sessions/collection';
      const staleAfterRelogin = hostClient.requestOysterunSessionSurface('/sessions/collection');
      await flush(10);
      assert.equal(heldFetchResponses.length, 1, 'T12c-2: request must be in flight');
      hostClient.setOysterunHostSignedIn(false);
      hostClient.setOysterunHostSignedIn(true);
      heldFetchResponses.shift()!.resolve(makeMarked429ForHost('h-staleold0002.tunnel.oysterun.com'));
      let staleErr2: unknown = null;
      try {
        await staleAfterRelogin;
      } catch (err) {
        staleErr2 = err;
      }
      await flush(20);
      assert.equal(trafficLimit.isOysterunTrafficLimitError(staleErr2), true, 'T12c-2: stale caller must still receive typed OysterunTrafficLimitError');
      assert.equal(isTrafficLimitActive(), false, 'T12c-2: late 429 after sign-out/re-login must NOT activate quota');
      assert.equal(getHostUrl(), hostUrlBeforeRelogin, 'T12c-2: late 429 after re-login must NOT overwrite shared increase URL');
      assert.equal(limitEvents, 0, 'T12c-2: late 429 after re-login must NOT dispatch traffic-limit event');
      assert.equal(document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]').length, 0, 'T12c-2: must NOT show shell notice');
      assert.equal((await historyMod.readOysterunNotificationHistory()).length, historyBeforeRelogin, 'T12c-2: must NOT append notification history');

      // (3) Pre-sign-out request resolves AFTER re-login AND a NEWER quota already exists ->
      //     must NOT overwrite newer increase URL, emit event, or corrupt newer recovery state!
      heldFetchResponses = [];
      holdNextPathname = '/sessions/collection';
      const staleVsNewer = hostClient.requestOysterunSessionSurface('/sessions/collection');
      await flush(10);
      assert.equal(heldFetchResponses.length, 1, 'T12c-3: stale request must be in flight');
      hostClient.setOysterunHostSignedIn(false);
      hostClient.setOysterunHostSignedIn(true);

      // Activate newer quota on current active scope with newer permanent host URL.
      const newerQuotaReq = trafficLimit.beginOysterunTrafficLimitRequest('/sessions/collection', {
        transportKind: 'bootstrap',
      });
      const newerQuotaRes = makeMarked429ForHost('h-newerhost0009.tunnel.oysterun.com');
      newerQuotaReq.bindResponse(newerQuotaRes, { transportKind: 'bootstrap', staleScope: false });
      try {
        trafficLimit.throwIfOysterunTrafficLimit(newerQuotaRes, '/sessions/collection');
      } catch {
        // expected active-scope error
      }
      await flush(20);
      assert.equal(isTrafficLimitActive(), true, 'T12c-3: newer active-scope quota must be active');
      assert.equal(getHostUrl(), 'https://h-newerhost0009.tunnel.oysterun.com');
      const eventsAfterNewer = limitEvents;
      const historyAfterNewer = (await historyMod.readOysterunNotificationHistory()).length;

      // Now resolve the stale pre-sign-out 429 with an older/different host header.
      heldFetchResponses.shift()!.resolve(makeMarked429ForHost('h-staleold0003.tunnel.oysterun.com'));
      let staleErr3: unknown = null;
      try {
        await staleVsNewer;
      } catch (err) {
        staleErr3 = err;
      }
      await flush(20);
      assert.equal(trafficLimit.isOysterunTrafficLimitError(staleErr3), true, 'T12c-3: stale caller still gets typed error');
      assert.equal(isTrafficLimitActive(), true, 'T12c-3: newer quota must remain active');
      assert.equal(
        getHostUrl(),
        'https://h-newerhost0009.tunnel.oysterun.com',
        'T12c-3: stale late 429 MUST NOT overwrite newer quota increase URL'
      );
      assert.equal(limitEvents, eventsAfterNewer, 'T12c-3: stale late 429 MUST NOT dispatch extra traffic-limit event');
      assert.equal((await historyMod.readOysterunNotificationHistory()).length, historyAfterNewer, 'T12c-3: must NOT add history');
      assert.equal(document.querySelectorAll('[data-testid="oysterun-traffic-limit-shell-notice"]').length, 1);

      // Active-scope recovery still clears cleanly after stale late 429.
      const recRes = await hostClient.requestOysterunSessionSurface('/sessions/collection');
      assert.ok(recRes);
      await flush(10);
      assert.equal(isTrafficLimitActive(), false, 'T12c-3: fresh active-scope recovery must clear newer quota');
    } finally {
      window.removeEventListener(trafficLimit.OYSTERUN_TRAFFIC_LIMIT_EVENT, onLimitEvent);
      hostClient.setOysterunHostSignedIn(true);
      clearTrafficLimit('t12c_cleanup');
      await flush(10);
    }
  }

  // ── T12a + T12b: Real custom Host origin (https://myhost.tunnel.oysterun.com) + permanent
  //        X-Oysterun-Relay-Host increase link + /sites/ helper parity + retired Matrix client
  //        late marked 429 (both inactive and while newer quota already active).
  {
    const req = createRequire(join(webChatRoot, 'package.json'));
    const esbuild = req('esbuild');
    const srcRoot = join(webChatRoot, 'src');
    const stubs: Record<string, string> = {
      'matrix-js-sdk': `
        export class IndexedDBStore {
          constructor(opts) { this.opts = opts; }
          async startup() {}
          async save() {}
          async setSyncData() {}
          async deleteAllData() {}
          setFilterIdByName() {}
          storeFilter() {}
        }
        export const Filter = { fromJson: (_u, id, def) => ({ id, def }) };
        export function createClient(opts) {
          return {
            opts,
            store: opts.store,
            fetchFn: opts.fetchFn,
            startCount: 0,
            stopCount: 0,
            setMaxListeners() {},
            on() {},
            removeListener() {},
            getSafeUserId: () => opts.userId,
            async startClient() { this.startCount += 1; },
            stopClient() { this.stopCount += 1; },
            async logout() {},
            async clearStores() {},
          };
        }
      `,
      'oysterun-device': `
        export const isOysterunNativeApp = () => false;
        export const getOysterunAppStartPageUrl = () => '/app/start';
        export const OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT = 'oysterun-native-window-focus';
      `,
      'sw-session': `export const pushSessionToSW = () => {};`,
      'nav-store': `export const clearNavToActivePathStore = () => {};`,
      'proof-fields': `export const recordMatrixClientInitProof = () => {};`,
      'managed-browser': `
        const transportKinds = new WeakMap();
        export const classifyManagedHostBrowserOrigin = () => ({ kind: 'managed_endpoint', managed_transport_enabled: true });
        export const recordManagedHostMatrixSyncDiagnostic = () => {};
        export const ensureManagedHostBrowserConnectionActive = () => {};
        export const closeManagedHostBrowserConnection = () => {};
        export const configureManagedHostTicketProvider = () => {};
        export const getManagedHostCloudIdentity = () => null;
        export const getManagedHostPresenceConfiguration = () => null;
        export const isTrustedManagedCloudApiOrigin = () => false;
        export const normalizeTrustedManagedCloudStage = (s) => s || 'prod';
        export const waitForManagedHostAvailability = async () => ({ available: true });
        export const invalidateManagedHostAvailabilityProbes = () => {};
        export const subscribeManagedHostConnectionStatus = () => () => {};
        export const getManagedHostConnectionStatus = () => ({ managed_host_unavailable: false });
        export const getManagedHostResponseTransportKind = (res) => (res && transportKinds.get(res)) || null;
        export async function managedHostFetch(input, init, options) {
          const result = await globalThis.__t12ManagedFetch(input, init, options);
          if (result && result.response) {
            if (result.transportKind) {
              transportKinds.set(result.response, result.transportKind);
              options?.onDispatch?.(result.transportKind);
            }
            return result.response;
          }
          return result;
        }
        export const managedBlobUpload = managedHostFetch;
        export const managedBlobDownload = managedHostFetch;
      `,
    };
    const entry = `
      import * as initMatrix from '${join(srcRoot, 'client/initMatrix.ts')}';
      import * as hostClient from '${join(srcRoot, 'oysterun/OysterunHostClient.ts')}';
      import * as trafficLimit from '${join(srcRoot, 'oysterun/oysterunTrafficLimit.ts')}';
      export { initMatrix, hostClient, trafficLimit };
    `;
    const built = await esbuild.build({
      stdin: { contents: entry, resolveDir: webChatRoot, loader: 'js' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      plugins: [
        {
          name: 't12-real-consumer-stubs',
          setup(build: {
            onResolve: (o: { filter: RegExp }, cb: (args: { path: string }) => unknown) => void;
            onLoad: (o: { filter: RegExp; namespace: string }, cb: (args: { path: string }) => unknown) => void;
          }) {
            const map: Array<[RegExp, string]> = [
              [/^matrix-js-sdk$/, 'matrix-js-sdk'],
              [/\/oysterun\/device\/OysterunDevice$/, 'oysterun-device'],
              [/\/sw-session$/, 'sw-session'],
              [/\/app\/state\/navToActivePath$/, 'nav-store'],
              [/\/oysterun\/OysterunProofFields$/, 'proof-fields'],
              [/\/connectivity\/managed-host-browser\.mjs$/, 'managed-browser'],
            ];
            build.onResolve({ filter: /.*/ }, (args) => {
              const hit = map.find(([re]) => re.test(args.path));
              return hit ? { path: hit[1], namespace: 'stub' } : undefined;
            });
            build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
              contents: stubs[args.path],
              loader: 'js',
            }));
          },
        },
      ],
    });

    const origWindow = globals.window;
    const origCustomEvent = globals.CustomEvent;
    const t12EventTarget = new EventTarget();
    const t12Storage = new Map<string, string>();
    const t12LocalStorage = {
      getItem: (k: string) => t12Storage.get(k) ?? null,
      setItem: (k: string, v: string) => { t12Storage.set(k, String(v)); },
      removeItem: (k: string) => { t12Storage.delete(k); },
      clear: () => { t12Storage.clear(); },
    };
    const t12Window = {
      addEventListener: t12EventTarget.addEventListener.bind(t12EventTarget),
      removeEventListener: t12EventTarget.removeEventListener.bind(t12EventTarget),
      dispatchEvent: t12EventTarget.dispatchEvent.bind(t12EventTarget),
      location: {
        href: 'https://myhost.tunnel.oysterun.com/app/sessions/s1/chat',
        origin: 'https://myhost.tunnel.oysterun.com',
        protocol: 'https:',
        host: 'myhost.tunnel.oysterun.com',
        hostname: 'myhost.tunnel.oysterun.com',
        pathname: '/app/sessions/s1/chat',
        search: '',
        reload: () => {},
        replace: () => {},
      },
      localStorage: t12LocalStorage,
      sessionStorage: t12LocalStorage,
      indexedDB: { databases: async () => [], deleteDatabase: () => {} },
      setTimeout,
      clearTimeout,
    };
    globals.CustomEvent = class<T = unknown> extends Event {
      detail: T | undefined;
      constructor(type: string, init?: { detail?: T }) {
        super(type);
        this.detail = init?.detail;
      }
    };
    globals.window = t12Window;
    globals.localStorage = t12LocalStorage;
    globals.global = globalThis;
    globals.indexedDB = t12Window.indexedDB;

    let t12Requests = 0;
    const T12_MAX_REQUESTS = 40;
    const makeResWithUrl = (body: string, status: number, url: string, headers: Record<string, string> = {}) => {
      const res = new Response(body, { status, headers });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    };

    try {
      const t12Mod = await import(
        `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
      );
      const { initMatrix: im, hostClient: hc, trafficLimit: tl } = t12Mod;

      let limitEvents = 0;
      let clearedEvents = 0;
      t12Window.addEventListener(tl.OYSTERUN_TRAFFIC_LIMIT_EVENT, () => { limitEvents += 1; });
      t12Window.addEventListener(tl.OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, () => { clearedEvents += 1; });

      // T12a: Custom Host origin recovery + permanent increase link + /sites/ & --sites parity
      assert.equal(tl.isRelayRecoveryExemptPath('/sites/demo/index.html'), true, 'T12a: /sites/... must be recovery-exempt');
      assert.equal(tl.isRelayRecoveryExemptPath('/sites/'), true, 'T12a: /sites/ must be recovery-exempt');
      assert.equal(tl.isRelayRecoveryExemptPath('/sites'), true, 'T12a: /sites must be recovery-exempt');
      assert.equal(tl.isRelayRecoveryExemptPath('https://myhost.tunnel.oysterun.com/sites/demo/index.html'), true, 'T12a: full URL /sites/ must be exempt');
      assert.equal(tl.isRelayRecoveryExemptPath('https://myhost--sites.tunnel.oysterun.com/sessions/collection'), true, 'T12a: custom --sites origin must be exempt');
      assert.equal(tl.isRelayRecoveryExemptPath('https://h-c17e3host0001--sites.tunnel.oysterun.com/index.html'), true, 'T12a: permanent --sites origin must be exempt');
      assert.equal(tl.isRelayRecoveryExemptPath('/sites-other'), false, 'T12a: /sites-other must NOT false-positive as /sites/');
      assert.equal(tl.isRelayRecoveryExemptPath('/sessions/collection'), false, 'T12a: /sessions/collection must NOT be exempt');

      const mxCustom = await im.initClient(
        { baseUrl: 'https://myhost.tunnel.oysterun.com', accessToken: 't-c', userId: '@u:c', deviceId: 'D-C' },
        { hostSessionId: 's-custom', matrixRoomId: '!r-custom:c' }
      );
      await im.startClient(mxCustom);
      assert.equal(mxCustom.startCount, 1);

      let mode = 'custom_429';
      let resolvePreQuotaCustom: ((v: { response: Response; transportKind: string }) => void) | null = null;
      globals.__t12ManagedFetch = async (input: RequestInfo | URL) => {
        t12Requests += 1;
        assert.ok(t12Requests <= T12_MAX_REQUESTS, `T12 request cap exceeded: ${t12Requests}`);
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (u.includes('prequota=1')) {
          return await new Promise<{ response: Response; transportKind: string }>((r) => {
            resolvePreQuotaCustom = r;
          });
        }
        if (mode === 'custom_429') {
          return {
            response: makeResWithUrl(
              '<html>Traffic limit</html>',
              429,
              'https://myhost.tunnel.oysterun.com/sessions/collection',
              {
                'Content-Type': 'text/html',
                'X-Oysterun-Relay-Limit': 'oysterun',
                'X-Oysterun-Relay-Host': 'h-c17e3host0001.tunnel.oysterun.com',
              }
            ),
            transportKind: 'bootstrap',
          };
        }
        if (mode === 'custom_200') {
          return {
            response: makeResWithUrl(
              JSON.stringify({ ok: true, sessions: [], rows: [] }),
              200,
              `https://myhost.tunnel.oysterun.com${u.startsWith('/') ? u : new URL(u).pathname}`,
              { 'Content-Type': 'application/json' }
            ),
            transportKind: 'bootstrap',
          };
        }
        if (mode === 'custom_200_with_perm_header') {
          return {
            response: makeResWithUrl(
              JSON.stringify({ ok: true, sessions: [], rows: [] }),
              200,
              'https://myhost.tunnel.oysterun.com/sessions/collection',
              {
                'Content-Type': 'application/json',
                'X-Oysterun-Relay-Host': 'h-c17e3host0001.tunnel.oysterun.com',
              }
            ),
            transportKind: 'bootstrap',
          };
        }
        if (mode === 'custom_200_wrong_header') {
          return {
            response: makeResWithUrl(
              JSON.stringify({ ok: true, sessions: [], rows: [] }),
              200,
              'https://myhost.tunnel.oysterun.com/sessions/collection',
              {
                'Content-Type': 'application/json',
                'X-Oysterun-Relay-Host': 'h-other9999.tunnel.oysterun.com',
              }
            ),
            transportKind: 'bootstrap',
          };
        }
        if (mode === 'custom_redirect_cross') {
          return {
            response: makeResWithUrl(
              JSON.stringify({ ok: true }),
              200,
              'https://h-c17e3host0001.tunnel.oysterun.com/sessions/collection',
              { 'Content-Type': 'application/json' }
            ),
            transportKind: 'bootstrap',
          };
        }
        if (mode === 'custom_redirect_sites') {
          return {
            response: makeResWithUrl(
              JSON.stringify({ ok: true }),
              200,
              'https://myhost.tunnel.oysterun.com/sites/demo/index.html',
              { 'Content-Type': 'application/json' }
            ),
            transportKind: 'bootstrap',
          };
        }
        if (mode === 'custom_webrtc') {
          return {
            response: makeResWithUrl(JSON.stringify({ ok: true }), 200, 'https://myhost.tunnel.oysterun.com/sessions/collection', { 'Content-Type': 'application/json' }),
            transportKind: 'webrtc',
          };
        }
        if (mode === 'custom_direct') {
          return {
            response: makeResWithUrl(JSON.stringify({ ok: true }), 200, 'https://myhost.tunnel.oysterun.com/sessions/collection', { 'Content-Type': 'application/json' }),
            transportKind: 'direct_host',
          };
        }
        return {
          response: makeResWithUrl(JSON.stringify({ ok: true }), 200, 'https://myhost.tunnel.oysterun.com/sessions/collection', { 'Content-Type': 'application/json' }),
          transportKind: 'bootstrap',
        };
      };

      // Ordinary unmarked 429 and site-scoped 429 on custom Host origin must NOT activate Oysterun quota.
      const plain429Custom = makeResWithUrl(JSON.stringify({ error: 'rate limited' }), 429, 'https://myhost.tunnel.oysterun.com/sessions/collection', { 'Content-Type': 'application/json' });
      const site429Custom = makeResWithUrl('<html>Site limit</html>', 429, 'https://myhost.tunnel.oysterun.com/sites/demo/index.html', { 'Content-Type': 'text/html', 'X-Oysterun-Relay-Limit': 'site', 'X-Oysterun-Relay-Host': 'h-c17e3host0001.tunnel.oysterun.com' });
      assert.equal(tl.observeOysterunHostResponse(plain429Custom, '/sessions/collection'), false, 'T12a: ordinary 429 on custom Host must NOT activate quota');
      assert.equal(tl.observeOysterunHostResponse(site429Custom, '/sites/demo/index.html'), false, 'T12a: site 429 on custom Host must NOT activate Oysterun Host quota');
      assert.equal(tl.isOysterunTrafficLimitActive(), false);
      assert.equal(limitEvents, 0);

      // Start a pre-quota request before 429
      const preQuotaCustom = hc.requestOysterunSessionSurface('/sessions/collection?prequota=1');
      await flush(5);
      assert.ok(resolvePreQuotaCustom);

      // Hit HAProxy 429 on custom Host origin (with permanent X-Oysterun-Relay-Host header!)
      mode = 'custom_429';
      let customErr: unknown = null;
      try {
        await hc.requestOysterunSessionSurface('/sessions/collection');
      } catch (err) {
        customErr = err;
      }
      await flush(10);
      assert.equal(tl.isOysterunTrafficLimitError(customErr), true, 'T12a: custom Host 429 must throw OysterunTrafficLimitError');
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: custom Host quota must be active');
      assert.equal(
        tl.getOysterunTrafficLimitHostUrl(),
        'https://h-c17e3host0001.tunnel.oysterun.com',
        'T12a: permanent X-Oysterun-Relay-Host must be preserved for P787 increase link'
      );
      assert.equal(mxCustom.stopCount, 1, 'T12a: live Matrix client must pause on custom Host quota');

      // Negative controls on custom Host origin — NONE may clear quota:
      // 1. Pre-quota delayed 200
      resolvePreQuotaCustom!({
        response: makeResWithUrl(JSON.stringify({ ok: true }), 200, 'https://myhost.tunnel.oysterun.com/sessions/collection', { 'Content-Type': 'application/json' }),
        transportKind: 'bootstrap',
      });
      await preQuotaCustom;
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: pre-quota 200 must NOT clear custom Host quota');

      // 2. Cross-origin (permanent h- and unrelated) 200
      const permCrossCtx = tl.beginOysterunTrafficLimitRequest('https://h-c17e3host0001.tunnel.oysterun.com/sessions/collection', { transportKind: 'bootstrap' }).snapshot();
      tl.observeOysterunHostResponse(makeResWithUrl('{}', 200, 'https://h-c17e3host0001.tunnel.oysterun.com/sessions/collection'), 'https://h-c17e3host0001.tunnel.oysterun.com/sessions/collection', permCrossCtx);
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: cross-origin permanent h- 200 must NOT clear custom Host quota');

      // 3. Redirected to another origin or exempt /sites/ path
      mode = 'custom_redirect_cross';
      await hc.requestOysterunSessionSurface('/sessions/collection');
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: cross-origin redirect must NOT clear custom Host quota');
      mode = 'custom_redirect_sites';
      await hc.requestOysterunSessionSurface('/sessions/collection');
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: redirect to /sites/ must NOT clear custom Host quota');

      // 4. WebRTC, direct_host, cached, staleScope, /sites/, --sites, /health, wrong X-Oysterun-Relay-Host
      mode = 'custom_webrtc';
      await hc.requestOysterunSessionSurface('/sessions/collection');
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: WebRTC 200 must NOT clear custom Host quota');
      mode = 'custom_direct';
      await hc.requestOysterunSessionSurface('/sessions/collection');
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: direct_host 200 must NOT clear custom Host quota');
      mode = 'custom_200_wrong_header';
      await hc.requestOysterunSessionSurface('/sessions/collection');
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: mismatched X-Oysterun-Relay-Host 200 must NOT clear custom Host quota');

      const cachedCustomCtx = tl.beginOysterunTrafficLimitRequest('/sessions/collection', { transportKind: 'bootstrap', cached: true }).snapshot();
      tl.observeOysterunHostResponse(makeResWithUrl('{}', 200, 'https://myhost.tunnel.oysterun.com/sessions/collection'), '/sessions/collection', cachedCustomCtx);
      const staleCustomCtx = tl.beginOysterunTrafficLimitRequest('/sessions/collection', { transportKind: 'bootstrap', staleScope: true }).snapshot();
      tl.observeOysterunHostResponse(makeResWithUrl('{}', 200, 'https://myhost.tunnel.oysterun.com/sessions/collection'), '/sessions/collection', staleCustomCtx);
      const sitesPathCtx = tl.beginOysterunTrafficLimitRequest('/sites/demo/index.html', { transportKind: 'bootstrap' }).snapshot();
      tl.observeOysterunHostResponse(makeResWithUrl('<html>site</html>', 200, 'https://myhost.tunnel.oysterun.com/sites/demo/index.html'), '/sites/demo/index.html', sitesPathCtx);
      const customDashSitesCtx = tl.beginOysterunTrafficLimitRequest('https://myhost--sites.tunnel.oysterun.com/index.html', { transportKind: 'bootstrap' }).snapshot();
      tl.observeOysterunHostResponse(makeResWithUrl('<html>site</html>', 200, 'https://myhost--sites.tunnel.oysterun.com/index.html'), 'https://myhost--sites.tunnel.oysterun.com/index.html', customDashSitesCtx);
      mode = 'custom_200';
      await hc.requestOysterunSessionSurface('/health');
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12a: cached/stale/sites/--sites/health 200 must NOT clear custom Host quota');
      assert.equal(clearedEvents, 0, 'T12a: 0 cleared events before real same-origin recovery');

      // 5. Fresh same-origin gated bootstrap 200 on https://myhost.tunnel.oysterun.com -> CLEARS EXACTLY ONCE!
      mode = 'custom_200';
      await hc.requestOysterunSessionSurface('/sessions/collection');
      await flush(10);
      assert.equal(tl.isOysterunTrafficLimitActive(), false, 'T12a: fresh same-origin gated bootstrap 200 on custom Host MUST clear quota');
      assert.equal(clearedEvents, 1, 'T12a: must emit oysterun-traffic-limit-cleared exactly once');
      assert.equal(mxCustom.startCount, 2, 'T12a: paused Matrix client must resume exactly once');

      // Second fresh 200 must emit zero additional cleared events.
      await hc.requestOysterunSessionSurface('/sessions/s1/status');
      await flush(10);
      assert.equal(clearedEvents, 1, 'T12a: second 200 must NOT emit duplicate cleared event');

      // 6. Re-trigger custom Host 429 and verify fresh 200 WITH matching permanent X-Oysterun-Relay-Host header also clears.
      mode = 'custom_429';
      try {
        await hc.requestOysterunSessionSurface('/sessions/collection');
      } catch {
        // expected
      }
      assert.equal(tl.isOysterunTrafficLimitActive(), true);
      mode = 'custom_200_with_perm_header';
      await hc.requestOysterunSessionSurface('/sessions/collection');
      await flush(10);
      assert.equal(tl.isOysterunTrafficLimitActive(), false, 'T12a: matching permanent X-Oysterun-Relay-Host on same-origin 200 must clear');
      assert.equal(clearedEvents, 2);

      // T12b: Retired Matrix client late marked 429 (observeOysterunHostResponse consumer)
      // (1) No newer quota active -> must NOT activate quota, overwrite increase URL, fire event, or stop live mx2!
      im.retireClient(mxCustom);
      const mx1 = await im.initClient(
        { baseUrl: 'https://myhost.tunnel.oysterun.com', accessToken: 't-1', userId: '@u:1', deviceId: 'D-1' },
        { hostSessionId: 's-1', matrixRoomId: '!r-1:1' }
      );
      await im.startClient(mx1);

      let resolveMx1Late429: ((v: { response: Response; transportKind: string }) => void) | null = null;
      globals.__t12ManagedFetch = async (input: RequestInfo | URL) => {
        t12Requests += 1;
        assert.ok(t12Requests <= T12_MAX_REQUESTS);
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (u.includes('mx1_late=1')) {
          return await new Promise<{ response: Response; transportKind: string }>((r) => {
            resolveMx1Late429 = r;
          });
        }
        if (u.includes('mx2_newer_429=1')) {
          return {
            response: makeResWithUrl('<html>limit</html>', 429, 'https://myhost.tunnel.oysterun.com/_matrix/client/v3/sync', {
              'Content-Type': 'text/html',
              'X-Oysterun-Relay-Limit': 'oysterun',
              'X-Oysterun-Relay-Host': 'h-newer0002.tunnel.oysterun.com',
            }),
            transportKind: 'bootstrap',
          };
        }
        return {
          response: makeResWithUrl('{}', 200, 'https://myhost.tunnel.oysterun.com/_matrix/client/v3/sync'),
          transportKind: 'bootstrap',
        };
      };

      const mx1LatePromise = mx1.fetchFn('https://myhost.tunnel.oysterun.com/_matrix/client/v3/sync?mx1_late=1');
      await flush(5);
      assert.ok(resolveMx1Late429, 'T12b-1: mx1 /sync must be in flight');

      im.retireClient(mx1);
      const mx2 = await im.initClient(
        { baseUrl: 'https://myhost.tunnel.oysterun.com', accessToken: 't-2', userId: '@u:2', deviceId: 'D-2' },
        { hostSessionId: 's-2', matrixRoomId: '!r-2:2' }
      );
      await im.startClient(mx2);
      assert.equal(mx2.startCount, 1);
      assert.equal(mx2.stopCount, 0);

      const eventsBeforeRetired429 = limitEvents;
      const hostUrlBeforeRetired429 = tl.getOysterunTrafficLimitHostUrl();
      resolveMx1Late429!({
        response: makeResWithUrl('<html>limit</html>', 429, 'https://myhost.tunnel.oysterun.com/_matrix/client/v3/sync', {
          'Content-Type': 'text/html',
          'X-Oysterun-Relay-Limit': 'oysterun',
          'X-Oysterun-Relay-Host': 'h-retired0001.tunnel.oysterun.com',
        }),
        transportKind: 'bootstrap',
      });
      await mx1LatePromise;
      await flush(10);

      assert.equal(tl.isOysterunTrafficLimitActive(), false, 'T12b-1: retired mx1 late 429 must NOT activate quota');
      assert.equal(tl.getOysterunTrafficLimitHostUrl(), hostUrlBeforeRetired429, 'T12b-1: retired mx1 late 429 must NOT overwrite increase URL');
      assert.equal(limitEvents, eventsBeforeRetired429, 'T12b-1: retired mx1 late 429 must NOT emit traffic-limit event');
      assert.equal(mx2.stopCount, 0, 'T12b-1: retired mx1 late 429 must NOT stop live mx2');

      // (2) Newer quota ALREADY active on mx2 -> retired mx1 late 429 must NOT overwrite increase URL,
      //     emit event, or corrupt newer recovery origin!
      resolveMx1Late429 = null;
      const mx1LateWhileNewer = mx1.fetchFn('https://oldhost.tunnel.oysterun.com/_matrix/client/v3/sync?mx1_late=1');
      await flush(5);
      assert.ok(resolveMx1Late429);

      await mx2.fetchFn('https://myhost.tunnel.oysterun.com/_matrix/client/v3/sync?mx2_newer_429=1');
      await flush(10);
      assert.equal(tl.isOysterunTrafficLimitActive(), true, 'T12b-2: newer quota on mx2 must be active');
      assert.equal(tl.getOysterunTrafficLimitHostUrl(), 'https://h-newer0002.tunnel.oysterun.com');
      assert.equal(mx2.stopCount, 1);
      const eventsAfterNewerMx2 = limitEvents;

      resolveMx1Late429!({
        response: makeResWithUrl('<html>limit</html>', 429, 'https://oldhost.tunnel.oysterun.com/_matrix/client/v3/sync', {
          'Content-Type': 'text/html',
          'X-Oysterun-Relay-Limit': 'oysterun',
          'X-Oysterun-Relay-Host': 'h-retired0009.tunnel.oysterun.com',
        }),
        transportKind: 'bootstrap',
      });
      await mx1LateWhileNewer;
      await flush(10);

      assert.equal(tl.isOysterunTrafficLimitActive(), true);
      assert.equal(
        tl.getOysterunTrafficLimitHostUrl(),
        'https://h-newer0002.tunnel.oysterun.com',
        'T12b-2: retired mx1 late 429 MUST NOT overwrite newer quota increase URL'
      );
      assert.equal(limitEvents, eventsAfterNewerMx2, 'T12b-2: retired mx1 late 429 MUST NOT emit extra traffic-limit event');

      // Fresh recovery on myhost (mx2's origin) must still clear the newer quota (origin not corrupted to oldhost!).
      await mx2.fetchFn('https://myhost.tunnel.oysterun.com/_matrix/client/v3/sync?recovered=1');
      await flush(10);
      assert.equal(tl.isOysterunTrafficLimitActive(), false, 'T12b-2: newer quota origin must remain intact and recover cleanly');
      assert.equal(mx2.startCount, 2, 'T12b-2: mx2 must resume exactly once');

      im.retireClient(mx2);
    } finally {
      globals.window = origWindow;
      globals.localStorage = dom.window.localStorage;
      globals.CustomEvent = origCustomEvent;
    }
  }
} finally {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  globalThis.fetch = origFetch;
  dom.window.close();
}

console.log('test-p849-quota-feedback-storm: all 12 test groups passed');
process.exit(0);
