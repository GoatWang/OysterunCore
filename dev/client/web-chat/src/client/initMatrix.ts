import { createClient, Filter, MatrixClient, IndexedDBStore } from 'matrix-js-sdk';
import { getOysterunAppStartPageUrl, isOysterunNativeApp } from '../oysterun/device/OysterunDevice';
import {
  classifyManagedHostBrowserOrigin,
  getManagedHostResponseTransportKind,
  managedHostFetch,
  recordManagedHostMatrixSyncDiagnostic,
} from '../../../connectivity/managed-host-browser.mjs';
import {
  createBackgroundSyncGate,
  DIRECT_BACKGROUND_SYNC_SLOTS,
  retryReconnectingClientsOnReturn,
  type BackgroundSyncGateClient,
} from '../../../connectivity/background-sync-gate.mjs';
import {
  createMatrixSyncLoopProbe,
  type MatrixSyncLoopProbe,
} from '../../../connectivity/matrix-sync-loop-probe.mjs';
import {
  createMatrixPageStartupCache,
  isMatrixPageStartupCachedResponse,
} from '../../../connectivity/matrix-page-startup-cache.mjs';
import { createSyncPositionReset } from './syncPositionReset.mjs';

import { clearNavToActivePathStore } from '../app/state/navToActivePath';
import type { Session } from '../app/state/sessions';
import { pushSessionToSW } from '../sw-session';
import { recordMatrixClientInitProof } from '../oysterun/OysterunProofFields';
import {
  OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT,
  OYSTERUN_TRAFFIC_LIMIT_EVENT,
  beginOysterunTrafficLimitRequest,
  isOysterunTrafficLimitActive,
  observeOysterunHostResponse,
} from '../oysterun/oysterunTrafficLimit';

export type RouteCMatrixCacheScope = {
  hostSessionId: string;
  matrixRoomId: string;
};

const OYSTERUN_CRYPTO_STARTUP_MODE = 'non_e2ee_unencrypted_facade';
const ROUTEC_CRYPTO_STARTUP_STATIC_PROOF =
  'oysterun_crypto_startup_mode=non_e2ee_unencrypted_facade;keys_upload_attempted=false;foundation_pass_claimed=false';
const ROUTEC_INDEXEDDB_CACHE_GENERATION = 'p025-v2';
const ROUTEC_INDEXEDDB_DB_NAME_PREFIX =
  `oysterun-routec-web-sync-store-${ROUTEC_INDEXEDDB_CACHE_GENERATION}`;
const ROUTEC_LEGACY_GLOBAL_INDEXEDDB_DB_NAME = 'web-sync-store';
const ROUTEC_INDEXEDDB_SCOPE_SEGMENT_MAX_LENGTH = 96;
// P389 + P408: one sync-loop probe per client (warm clients keep running).
const matrixSyncLoopProbes = new WeakMap<MatrixClient, MatrixSyncLoopProbe>();

// P408 requirements 1-2: versions, push rules and the sync filter are
// obtained once per page and reused by every later client.
const routeCPageStartupCache = createMatrixPageStartupCache();
export const routeCPageStartupFetch = routeCPageStartupCache.startupFetch(managedHostFetch);

// P408: on a Direct Host address the browser's per-origin connection limit is
// shared by every warm client's long-poll; background /sync requests take
// turns there (background-sync-gate.mjs). The Managed transport has no limit.
const routeCBackgroundSyncGate = createBackgroundSyncGate({
  maxConcurrent:
    classifyManagedHostBrowserOrigin().managed_transport_enabled === true
      ? Infinity
      : DIRECT_BACKGROUND_SYNC_SLOTS,
});
const routeCBackgroundSyncClients = new WeakMap<MatrixClient, BackgroundSyncGateClient>();
// P784 F2: the running clients the page shows (not parked warm ones).
const routeCShownClients = new Set<MatrixClient>();
// Clients that were started via startClient() and have not been deliberately stopped/retired/logged out.
const routeCRunningClients = new Set<MatrixClient>();
// Running or deferred-start clients paused specifically by confirmed Oysterun relay quota.
const routeCTrafficLimitPausedClients = new Set<MatrixClient>();
// Clients deliberately stopped/retired/logged out/reset or failed during startup; never auto-resumed.
const routeCDeliberatelyStoppedClients = new WeakSet<MatrixClient>();
// Re-entrancy guard distinguishing internal traffic-limit pause from deliberate caller stopClient().
const routeCInternalTrafficPause = new WeakSet<MatrixClient>();

function markMatrixClientDeliberatelyStopped(mx: MatrixClient): void {
  routeCDeliberatelyStoppedClients.add(mx);
  routeCRunningClients.delete(mx);
  routeCTrafficLimitPausedClients.delete(mx);
  routeCShownClients.delete(mx);
}

function pauseMatrixClientForTrafficLimit(mx: MatrixClient): void {
  if (routeCDeliberatelyStoppedClients.has(mx)) {
    routeCRunningClients.delete(mx);
    routeCTrafficLimitPausedClients.delete(mx);
    return;
  }
  routeCRunningClients.delete(mx);
  routeCTrafficLimitPausedClients.add(mx);
  routeCInternalTrafficPause.add(mx);
  try {
    mx.stopClient();
  } finally {
    routeCInternalTrafficPause.delete(mx);
  }
}

const wrapTrafficLimitMatrixFetch =
  (baseFetch: typeof fetch, isClientActive: () => boolean): typeof fetch =>
  async (input, init) => {
    const urlStr =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const requestTracker = beginOysterunTrafficLimitRequest(urlStr);
    const response = await baseFetch(input, init);
    const cached = isMatrixPageStartupCachedResponse(response);
    const transportKind = getManagedHostResponseTransportKind(response);
    observeOysterunHostResponse(
      response,
      urlStr,
      requestTracker.snapshot({
        cached,
        transportKind,
        staleScope: !isClientActive(),
      })
    );
    return response;
  };

// P655: on a Direct Host address a silent network loss leaves the shown Session's /sync long-poll on a dead
// connection until its own deadline (desktop relay: the reply waited 22-24 s after return). Coming back to the page,
// or the browser coming back online, ends a long-poll that started before then (background-sync-gate.mjs).
// P784: the same on a Managed Host address (F1), and a shown client in RECONNECTING retries at once (F2). The App's
// own foreground state counts as a return too.
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  let leftAt: number | null = null;
  const left = () => {
    leftAt ??= Date.now();
  };
  const back = () => {
    if (document.visibilityState !== 'visible' || leftAt === null) return;
    leftAt = null;
    if (isOysterunTrafficLimitActive()) return;
    // P784 (HP): a long-poll sent while the page was hidden, before iOS suspended it, is just as stale.
    routeCBackgroundSyncGate.endForegroundLongPollsStartedBefore(Date.now());
    retryReconnectingClientsOnReturn(routeCShownClients);
  };
  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT, () => {
    for (const mx of [...routeCRunningClients]) {
      pauseMatrixClientForTrafficLimit(mx);
    }
  });
  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT, () => {
    const paused = [...routeCTrafficLimitPausedClients];
    routeCTrafficLimitPausedClients.clear();
    for (const mx of paused) {
      if (routeCDeliberatelyStoppedClients.has(mx) || routeCRunningClients.has(mx)) continue;
      void startClient(mx).catch(() => undefined);
    }
  });
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? left() : back()));
  window.addEventListener('pagehide', left);
  window.addEventListener('pageshow', back);
  window.addEventListener('online', () => routeCBackgroundSyncGate.endForegroundLongPollsStartedBefore(Date.now()));
  void (
    globalThis as { Capacitor?: { Plugins?: { App?: { addListener?: (...args: unknown[]) => unknown } } } }
  ).Capacitor?.Plugins?.App?.addListener?.('appStateChange', ({ isActive }: { isActive: boolean }) =>
    isActive ? back() : left()
  );
}

/** P408: a parked (warm) client syncs in the background; a shown one is never held back. */
export const setClientBackground = (mx: MatrixClient, background: boolean): void => {
  routeCBackgroundSyncClients.get(mx)?.setBackground(background);
  if (background) routeCShownClients.delete(mx);
  else routeCShownClients.add(mx);
};

/** P408: a background client still waiting for its turn to sync has not seen the latest events. */
export const isClientSyncBehind = (mx: MatrixClient): boolean =>
  routeCBackgroundSyncClients.get(mx)?.isBehind() === true;

function requiredRouteCMatrixCacheScope(
  cacheScope: RouteCMatrixCacheScope | undefined
): RouteCMatrixCacheScope {
  if (!cacheScope) {
    throw new Error('Route C Matrix cache scope requires Host bootstrap binding.');
  }
  if (!cacheScope.hostSessionId.trim()) {
    throw new Error('Route C Matrix cache scope requires a Host session id.');
  }
  if (!cacheScope.matrixRoomId.trim()) {
    throw new Error('Route C Matrix cache scope requires a Matrix room id.');
  }
  return cacheScope;
}

export function redirectToOysterunCapacitorBootstrapAfterWebChatAuthLoss(): boolean {
  if (!isOysterunNativeApp()) return false;
  window.location.replace(`${getOysterunAppStartPageUrl()}?logged_out=1`);
  return true;
}

function reloadAfterWebChatAuthReset(): void {
  if (redirectToOysterunCapacitorBootstrapAfterWebChatAuthLoss()) return;
  window.location.reload();
}

function routeCIndexedDBScopeSegment(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Route C IndexedDB cache scope missing required field: ${field}.`);
  }
  const scopedSegment = trimmed.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!scopedSegment) {
    throw new Error(`Route C IndexedDB cache scope field is not name-safe: ${field}.`);
  }
  return scopedSegment.slice(0, ROUTEC_INDEXEDDB_SCOPE_SEGMENT_MAX_LENGTH);
}

export function buildRouteCIndexedDBStoreDBName(
  session: Session,
  cacheScope: RouteCMatrixCacheScope
): string {
  const requiredCacheScope = requiredRouteCMatrixCacheScope(cacheScope);
  return [
    ROUTEC_INDEXEDDB_DB_NAME_PREFIX,
    routeCIndexedDBScopeSegment(session.baseUrl, 'baseUrl'),
    routeCIndexedDBScopeSegment(session.userId, 'userId'),
    routeCIndexedDBScopeSegment(requiredCacheScope.hostSessionId, 'hostSessionId'),
    routeCIndexedDBScopeSegment(requiredCacheScope.matrixRoomId, 'matrixRoomId'),
  ].join('__');
}

export const initClient = async (
  session: Session,
  routeCCacheScope: RouteCMatrixCacheScope
): Promise<MatrixClient> => {
  const cacheScope = requiredRouteCMatrixCacheScope(routeCCacheScope);
  const routeCIndexedDBStoreDBName = buildRouteCIndexedDBStoreDBName(session, cacheScope);
  recordMatrixClientInitProof(session, {
    oysterun_crypto_startup_mode: OYSTERUN_CRYPTO_STARTUP_MODE,
    routec_crypto_startup_static_proof: ROUTEC_CRYPTO_STARTUP_STATIC_PROOF,
    routec_indexeddb_store_db_name: routeCIndexedDBStoreDBName,
    routec_indexeddb_cache_generation: ROUTEC_INDEXEDDB_CACHE_GENERATION,
    routec_indexeddb_store_scope: 'host_origin+matrix_user_id+host_session_id+matrix_room_id',
    routec_indexeddb_store_db_name_source: 'oysterun_host_scoped_bootstrap_binding',
    routec_legacy_global_indexeddb_db_name: ROUTEC_LEGACY_GLOBAL_INDEXEDDB_DB_NAME,
    routec_legacy_global_indexeddb_store_used: false,
    routec_cache_checkpoint_boundary:
      'matrix_sync_checkpoint_bound_to_routec_host_session_and_room',
    routec_incremental_sync_checkpoint_policy:
      'reuse_checkpoint_only_with_matching_routec_host_session_room_db_name',
    host_session_id: cacheScope.hostSessionId,
    matrix_room_id: cacheScope.matrixRoomId,
    initRustCrypto_called: false,
    keys_upload_attempted: false,
    device_key_write_attempted: false,
    key_backup_write_attempted: false,
    cross_signing_attempted: false,
    broad_crypto_proxy_required: false,
    e2ee_support_claimed: false,
    raw_device_key_exposed: false,
    foundation_pass_claimed: false,
  });
  const indexedDBStore = new IndexedDBStore({
    indexedDB: global.indexedDB,
    localStorage: global.localStorage,
    dbName: routeCIndexedDBStoreDBName,
  });

  // P389: report the sync loop's own state (Host diagnostics only).
  const syncLoopProbe = createMatrixSyncLoopProbe({
    report: (event) => {
      recordManagedHostMatrixSyncDiagnostic(event);
    },
  });
  const backgroundSync = routeCBackgroundSyncGate.client();
  let resetClient: MatrixClient | undefined;
  const syncPositionReset = createSyncPositionReset({
    storageKey: `oysterun.sync-position-reset:${routeCIndexedDBStoreDBName}`,
    storage: window.sessionStorage,
    reset: async () => {
      if (resetClient) markMatrixClientDeliberatelyStopped(resetClient);
      resetClient?.stopClient();
      await indexedDBStore.deleteAllData().catch(() => undefined);
      window.location.reload();
    },
  });
  const mx = createClient({
    baseUrl: session.baseUrl,
    accessToken: session.accessToken,
    userId: session.userId,
    store: syncLoopProbe.wrapStore(indexedDBStore),
    deviceId: session.deviceId,
    timelineSupport: true,
    fetchFn: wrapTrafficLimitMatrixFetch(
      syncPositionReset.wrapFetch(
        backgroundSync.wrapFetch(
          syncLoopProbe.wrapFetch(routeCPageStartupCache.startupFetch(managedHostFetch))
        )
      ),
      () => Boolean(resetClient && !routeCDeliberatelyStoppedClients.has(resetClient))
    ),
  });
  resetClient = mx;
  const rawStopClient = mx.stopClient.bind(mx);
  mx.stopClient = (...args: Parameters<MatrixClient['stopClient']>) => {
    if (!routeCInternalTrafficPause.has(mx)) {
      markMatrixClientDeliberatelyStopped(mx);
    }
    return rawStopClient(...args);
  };
  syncLoopProbe.attach(mx);
  matrixSyncLoopProbes.set(mx, syncLoopProbe);
  routeCBackgroundSyncClients.set(mx, backgroundSync);
  routeCShownClients.add(mx);

  try {
    await indexedDBStore.startup();
    routeCPageStartupCache.seedSyncFilter(mx, session.userId, Filter);
  } catch (err) {
    markMatrixClientDeliberatelyStopped(mx);
    matrixSyncLoopProbes.get(mx)?.dispose();
    matrixSyncLoopProbes.delete(mx);
    throw err;
  }

  mx.setMaxListeners(50);

  return mx;
};

export const startClient = async (mx: MatrixClient) => {
  if (routeCDeliberatelyStoppedClients.has(mx) || routeCRunningClients.has(mx)) {
    return;
  }
  if (isOysterunTrafficLimitActive()) {
    routeCTrafficLimitPausedClients.add(mx);
    return;
  }
  routeCTrafficLimitPausedClients.delete(mx);
  routeCRunningClients.add(mx);
  try {
    await mx.startClient({
      lazyLoadMembers: true,
    });
  } catch (err) {
    routeCRunningClients.delete(mx);
    throw err;
  }
  if (routeCDeliberatelyStoppedClients.has(mx)) {
    routeCRunningClients.delete(mx);
    routeCTrafficLimitPausedClients.delete(mx);
    return;
  }
  if (isOysterunTrafficLimitActive()) {
    pauseMatrixClientForTrafficLimit(mx);
  }
};

/**
 * P408: stops a client the page no longer shows or keeps warm, after writing
 * its current state to the device copy (requirement 5); its sync probe goes
 * with it.
 */
export const retireClient = (mx: MatrixClient): void => {
  void Promise.resolve(mx.store.save(true)).catch(() => undefined);
  mx.stopClient();
  routeCShownClients.delete(mx);
  markMatrixClientDeliberatelyStopped(mx);
  matrixSyncLoopProbes.get(mx)?.dispose();
  matrixSyncLoopProbes.delete(mx);
};

/** P408 requirement 5: write a client's current state to the device copy (leaving its Session). */
export const saveClientCopy = (mx: MatrixClient): void => {
  void Promise.resolve(mx.store.save(true)).catch(() => undefined);
};

export const clearCacheAndReload = async (mx: MatrixClient) => {
  markMatrixClientDeliberatelyStopped(mx);
  mx.stopClient();
  clearNavToActivePathStore(mx.getSafeUserId());
  await mx.store.deleteAllData();
  window.location.reload();
};

export const logoutClient = async (mx: MatrixClient) => {
  markMatrixClientDeliberatelyStopped(mx);
  pushSessionToSW();
  mx.stopClient();
  try {
    await mx.logout();
  } catch {
    // ignore if failed to logout
  }
  await mx.clearStores();
  window.localStorage.clear();
  reloadAfterWebChatAuthReset();
};

export const clearLoginData = async () => {
  for (const mx of [...routeCRunningClients, ...routeCTrafficLimitPausedClients]) {
    markMatrixClientDeliberatelyStopped(mx);
  }
  const dbs = await window.indexedDB.databases();

  dbs.forEach((idbInfo) => {
    const { name } = idbInfo;
    if (name) {
      window.indexedDB.deleteDatabase(name);
    }
  });

  window.localStorage.clear();
  reloadAfterWebChatAuthReset();
};
