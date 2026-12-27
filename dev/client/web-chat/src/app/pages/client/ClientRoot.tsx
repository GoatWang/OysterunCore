import {
  Box,
  config,
  Icon,
  IconButton,
  Icons,
  Menu,
  MenuItem,
  PopOut,
  RectCords,
  Text,
} from 'folds';
import { HttpApiEvent, HttpApiEventHandlerMap, MatrixClient, Room, RoomEvent } from 'matrix-js-sdk';
import FocusTrap from 'focus-trap-react';
import React, {
  MouseEventHandler,
  ReactNode,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { App } from '@capacitor/app';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  useConfirmOysterunDraftLeave,
  useOysterunTransitionBlocker,
} from '../../../oysterun/OysterunNavigationBlocker';
import {
  clearCacheAndReload,
  clearLoginData,
  initClient,
  logoutClient,
  redirectToOysterunCapacitorBootstrapAfterWebChatAuthLoss,
  isClientSyncBehind,
  retireClient,
  saveClientCopy,
  setClientBackground,
} from '../../../client/initMatrix';
import { SplashScreen } from '../../components/splash-screen';
import { ServerConfigsLoader } from '../../components/ServerConfigsLoader';
import { CapabilitiesProvider } from '../../hooks/useCapabilities';
import { MediaConfigProvider } from '../../hooks/useMediaConfig';
import { sessionPhotoReads } from '../../utils/sessionPhotoReads';
import { MatrixClientProvider } from '../../hooks/useMatrixClient';
import { SpecVersions } from './SpecVersions';
import { AsyncStatus, useAsyncCallback } from '../../hooks/useAsyncCallback';
import { useSyncState } from '../../hooks/useSyncState';
import { stopPropagation } from '../../utils/keyboard';
import { SyncStatus } from './SyncStatus';
import { AuthMetadataProvider } from '../../hooks/useAuthMetadata';
import type { Session } from '../../state/sessions';
import { AutoDiscovery } from './AutoDiscovery';
import {
  acquireOysterunMatrixBootstrap,
  commitOysterunMatrixSessionBootstrap,
  forgetOysterunMatrixSessionToken,
  getOysterunCurrentMatrixBootstrap,
  getOysterunRouteCMatrixCacheScope,
  loadOysterunMatrixBootstrap,
  resetOysterunMatrixBootstrap,
  startOysterunMatrixClient,
} from '../../../oysterun/OysterunMatrixSessionProvider';
import {
  buildOysterunRouteCMatrixRecoveryDebugDetail,
  getOysterunHostSessionRouteSearch,
  getOysterunCleanSessionSurfaceFromPathname,
  getOysterunHostSessionChatPathForSession,
  getOysterunHostSessionIdFromPathname,
  hasOysterunHostSessionRoute,
  getOysterunRouteCRoomEntryBindingProof,
  isOysterunRouteCMatrixRecoveryDebugDetail,
  isOysterunRouteCMatrixRecoveryDebugTriggerEnabled,
  isOysterunCleanSessionAppPath,
  OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT,
  recordOysterunRouteCClientAuthLossDiagnostic,
  recordOysterunRouteCMatrixRecoveryTriggerProof,
  recordOysterunProof,
  ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM,
  getOysterunSessionDataSnapshot,
  subscribeOysterunSessionData,
  getOysterunRouteCHostSessionStatus,
  isOysterunCurrentChatReadOnly,
  consumeOysterunSessionStopJump,
  type OysterunMatrixBootstrapResponse,
  type OysterunRouteCMatrixRecoveryDebugTriggerKind,
} from '../../../oysterun/OysterunHostClient';
import {
  createWarmSessionClientPool,
  isWarmSessionClientUsable,
  type WarmSessionClientPool,
} from '../../../../../connectivity/warm-session-clients.mjs';
import {
  createReadOnlyResumeWatch,
  isStoppedSessionForbiddenSyncError,
  reconcileStoppedSessionTokens,
  retireStoppedSessionTarget,
} from '../../../../../connectivity/stopped-session-token.mjs';
import {
  createSessionSwitchDeadline,
  readableSessionSwitchError,
  requestWithSwitchRetry,
  SessionSwitchDeadlineError,
  untilAborted,
} from '../../../../../connectivity/session-switch-deadline.mjs';
import { classifyPostStopPage } from '../../../../../session-data/post-stop-navigation.mjs';
import { OysterunSessionShellProvider } from '../../../oysterun/OysterunSessionSwitcher';
import {
  createSessionTransitionState,
  OYSTERUN_SESSION_TRANSITION_VERIFICATION_DELAY_PARAM,
  sessionTransitionReducer,
  sessionTransitionVerificationDelayMs,
  shouldBlockSessionHistoryTransition,
} from '../../../../../connectivity/session-transition-state.mjs';
import {
  classifySessionChatNavigationFromUrls,
  SESSION_CHAT_NAVIGATION_OUTCOMES,
} from '../../../../../connectivity/session-navigation-intent.mjs';
import { OysterunRecoveryPage } from '../../../oysterun/OysterunRecoveryPage';
import {
  recordManagedHostBrowserDiagnostic,
  subscribeManagedHostConnectionStatus,
} from '../../../../../connectivity/managed-host-browser.mjs';
import { watchManagedHostReopen } from '../../../../../connectivity/managed-host-reopen.mjs';
import {
  expireOysterunHostSessionIfRejected,
  useOysterunHostAuthReconnectState,
} from '../../../oysterun/OysterunHostAuthBoundary';
import {
  createRouteCRoomEntryDeadline,
  createRouteCSingleFlightRecovery,
  ROUTEC_ROOM_ENTRY_AUTO_RETRY_MS,
  ROUTEC_ROOM_ENTRY_AUTO_RETRY_WINDOW_MS,
  ROUTEC_RECOVERY_TIMEOUT_MS,
  ROUTEC_SPEC_VERSIONS_TIMEOUT_MS,
  routeCRoomEntryNeedsRecovery,
} from '../../../oysterun/RouteCRoomEntryRecovery';
import {
  isOysterunInternalConnectivityStatusBarVisible,
  OysterunInternalConnectivityStatusBar,
} from '../../../oysterun/OysterunInternalConnectivityStatusBar';
import { getHomeSearchPath } from '../pathUtils';
import { isRouteCRoomEntryTimelineUsable } from './RouteCRoomEntry';
import { isOysterunLiveTimelineRebuildInProgress } from '../../../oysterun/OysterunTimelinePagination';
import { queueOysterunStaleSessionNotice } from '../../../oysterun/OysterunStaleSessionNotice';
import { hasOysterunInAppNavigation } from '../../../oysterun/OysterunInAppNavigation';
import { setOysterunSessionRebind } from '../../../oysterun/OysterunInAppNavigation';
import { subscribeOysterunAppForeground } from '../../../oysterun/device/OysterunAppForeground';

type RouteCRoomEntryState =
  | 'bootstrap_pending'
  | 'matrix_client_prepared_pending'
  | 'bound_room_missing_after_sync'
  | 'bound_room_ready'
  | 'matrix_client_error';

type RouteCBootstrapErrorState =
  | 'host_scoped_bootstrap_failed'
  | 'matrix_client_start_failed'
  | 'room_entry_timed_out';

// The Chat's own connection-status text (SyncStatus), shown while the Host restarts.
const ROUTEC_ROOM_ENTRY_RECONNECTING_COPY = 'Reconnecting...';

type OysterunHostRequestError = Error & {
  status?: number;
  data?: {
    code?: string;
    stale_clean_chat_target?: boolean;
  };
};

const STALE_CLEAN_SESSION_CHAT_RECOVERY_PATH = '/app/sessions?notice=stale_clean_chat';
const ROUTEC_MATRIX_RECOVERY_EVENT = 'oysterun-routec-matrix-resume';

const isStaleCleanChatBootstrapError = (error: Error): boolean => {
  const hostError = error as OysterunHostRequestError;
  return (
    hostError.status === 404 &&
    (hostError.data?.code === 'live_session_missing' ||
      hostError.data?.stale_clean_chat_target === true)
  );
};

const normalizeRoutePath = (pathname: string): string =>
  pathname.endsWith('/') ? pathname : `${pathname}/`;

const hasMatchingHostSessionRouteSearch = (routeSearch: string, currentSearch: string): boolean => {
  const routeParams = new URLSearchParams(routeSearch);
  const currentParams = new URLSearchParams(currentSearch);
  const routeSessionId = routeParams.get('session_id');
  if (routeSessionId) return currentParams.get('session_id') === routeSessionId;
  const routeHostSessionId = routeParams.get('host_session_id');
  if (routeHostSessionId) return currentParams.get('host_session_id') === routeHostSessionId;
  return false;
};

const buildRouteCCleanSessionSearchWithHandoff = (currentSearch: string): string => {
  const targetParams = new URLSearchParams();
  const currentParams = new URLSearchParams(currentSearch);
  const insertPath = currentParams.get('insert_path');
  if (insertPath) {
    targetParams.set('insert_path', insertPath);
  }
  const matrixRecoveryDebug = currentParams.get(ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM);
  if (matrixRecoveryDebug) {
    targetParams.set(ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM, matrixRecoveryDebug);
  }
  const query = targetParams.toString();
  return query ? `?${query}` : '';
};

const isReadyRouteCNonRoomPath = (pathname: string): boolean =>
  normalizeRoutePath(pathname) === getHomeSearchPath();

function ClientRootLoading({
  hostSessionId,
  matrixRoomId,
  roomEntryState,
  inLayout = false,
  copy,
}: {
  hostSessionId?: string;
  matrixRoomId?: string;
  roomEntryState: RouteCRoomEntryState;
  inLayout?: boolean;
  copy?: string;
}) {
  return (
    <SplashScreen
      inLayout={inLayout}
      copy={copy}
      loadingStage={roomEntryState}
      loadingSurface="web_chat_room_entry"
      proofAttributes={{
        'data-testid': 'oysterun-routec-room-entry-unready',
        'data-oysterun-clean-session-testid': 'oysterun-clean-session-room-entry-unready',
        'data-oysterun-routec-room-entry-contract': OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT,
        'data-oysterun-clean-session-room-entry-contract': OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT,
        'data-oysterun-routec-room-entry-state': roomEntryState,
        'data-oysterun-clean-session-room-entry-state': roomEntryState,
        'data-oysterun-routec-room-entry-ready': 'false',
        'data-oysterun-clean-session-room-entry-ready': 'false',
        'data-oysterun-routec-room-entry-unready': 'true',
        'data-oysterun-clean-session-room-entry-unready': 'true',
        'data-oysterun-routec-bootstrap-state': roomEntryState,
        'data-oysterun-clean-session-bootstrap-state': roomEntryState,
        'data-oysterun-routec-route-truth': 'query_only',
        'data-oysterun-clean-session-route-truth': 'query_only',
        'data-oysterun-routec-session-storage-route-truth': 'false',
        'data-oysterun-clean-session-session-storage-route-truth': 'false',
        'data-oysterun-routec-host-scoped-matrix-session': String(Boolean(hostSessionId)),
        'data-oysterun-clean-session-host-scoped-matrix-session': String(Boolean(hostSessionId)),
        'data-oysterun-routec-raw-matrix-login-visible': 'false',
        'data-oysterun-clean-session-raw-matrix-login-visible': 'false',
        'data-oysterun-routec-manual-token-visible': 'false',
        'data-oysterun-clean-session-manual-token-visible': 'false',
        'data-oysterun-routec-homeserver-picker-visible': 'false',
        'data-oysterun-clean-session-homeserver-picker-visible': 'false',
        'data-oysterun-host-session-id': hostSessionId,
        'data-oysterun-room-id': matrixRoomId,
        'data-oysterun-routec-composer-send-valid-from-unready': 'false',
        'data-oysterun-clean-session-composer-send-valid-from-unready': 'false',
      }}
    />
  );
}

function ClientRootBootstrapError({
  hostSessionId,
  matrixRoomId,
  errorState,
  error,
  onRetry,
}: {
  hostSessionId?: string;
  matrixRoomId?: string;
  errorState: RouteCBootstrapErrorState;
  error: Error;
  onRetry: () => void;
}) {
  return (
    <OysterunRecoveryPage
      state="chat_bootstrap_failed"
      title="Could not open Oysterun chat"
      message="Oysterun could not prepare the Host-scoped chat session for this browser."
      testId="oysterun-routec-bootstrap-error"
      diagnosticMessage={error.message}
      retryAction={{
        label: 'Retry',
        onClick: onRetry,
        testId: 'oysterun-routec-bootstrap-retry',
        proofTarget: 'host_scoped_bootstrap',
        proofAttributes: {
          'data-oysterun-clean-session-testid': 'oysterun-clean-session-bootstrap-retry',
          'data-oysterun-routec-retry-route-truth': 'query_only',
          'data-oysterun-clean-session-retry-route-truth': 'query_only',
          'data-oysterun-routec-raw-matrix-login-fallback': 'false',
          'data-oysterun-clean-session-raw-matrix-login-fallback': 'false',
        },
      }}
      proofAttributes={{
        'data-oysterun-clean-session-testid': 'oysterun-clean-session-bootstrap-error',
        'data-oysterun-routec-bootstrap-state': errorState,
        'data-oysterun-clean-session-bootstrap-state': errorState,
        'data-oysterun-routec-route-truth': 'query_only',
        'data-oysterun-clean-session-route-truth': 'query_only',
        'data-oysterun-routec-session-storage-route-truth': 'false',
        'data-oysterun-clean-session-session-storage-route-truth': 'false',
        'data-oysterun-routec-host-scoped-matrix-session': String(Boolean(hostSessionId)),
        'data-oysterun-clean-session-host-scoped-matrix-session': String(Boolean(hostSessionId)),
        'data-oysterun-routec-retry-path': 'host_scoped_bootstrap',
        'data-oysterun-clean-session-retry-path': 'host_scoped_bootstrap',
        'data-oysterun-routec-raw-matrix-login-visible': 'false',
        'data-oysterun-clean-session-raw-matrix-login-visible': 'false',
        'data-oysterun-routec-manual-token-visible': 'false',
        'data-oysterun-clean-session-manual-token-visible': 'false',
        'data-oysterun-routec-homeserver-picker-visible': 'false',
        'data-oysterun-clean-session-homeserver-picker-visible': 'false',
        'data-oysterun-host-session-id': hostSessionId,
        'data-oysterun-room-id': matrixRoomId,
      }}
    />
  );
}

function RouteCRoomEntryTimelineBoundary({
  enabled,
  room,
  children,
}: {
  enabled: boolean;
  room: Room | undefined;
  children: ReactNode;
}) {
  const liveTimelineRef = useRef(
    enabled && room ? room.getUnfilteredTimelineSet().getLiveTimeline() : undefined
  );
  const [liveTimelineGeneration, setLiveTimelineGeneration] = useState(0);

  useEffect(() => {
    if (!enabled || !room) return undefined;
    const syncLiveTimelineIdentity = () => {
      const nextLiveTimeline = room.getUnfilteredTimelineSet().getLiveTimeline();
      if (liveTimelineRef.current === nextLiveTimeline) return;
      liveTimelineRef.current = nextLiveTimeline;
      // P330: the open Chat rebuilt the live timeline itself and shows it; remounting would discard its view.
      if (isOysterunLiveTimelineRebuildInProgress(room.roomId)) return;
      setLiveTimelineGeneration((generation) => generation + 1);
    };

    room.on(RoomEvent.TimelineReset, syncLiveTimelineIdentity);
    room.on(RoomEvent.TimelineRefresh, syncLiveTimelineIdentity);
    syncLiveTimelineIdentity();
    return () => {
      room.removeListener(RoomEvent.TimelineReset, syncLiveTimelineIdentity);
      room.removeListener(RoomEvent.TimelineRefresh, syncLiveTimelineIdentity);
    };
  }, [enabled, room]);

  const boundaryKey = enabled && room ? `${room.roomId}:${liveTimelineGeneration}` : 'generic';
  return <React.Fragment key={boundaryKey}>{children}</React.Fragment>;
}

function ClientRootOptions({ mx }: { mx?: MatrixClient }) {
  const [menuAnchor, setMenuAnchor] = useState<RectCords>();

  const handleToggle: MouseEventHandler<HTMLButtonElement> = (evt) => {
    const cords = evt.currentTarget.getBoundingClientRect();
    setMenuAnchor((currentState) => {
      if (currentState) return undefined;
      return cords;
    });
  };

  return (
    <IconButton
      style={{
        position: 'absolute',
        top: config.space.S100,
        right: config.space.S100,
      }}
      variant="Background"
      fill="None"
      onClick={handleToggle}
    >
      <Icon size="200" src={Icons.VerticalDots} />
      <PopOut
        anchor={menuAnchor}
        position="Bottom"
        align="End"
        offset={6}
        content={
          <FocusTrap
            focusTrapOptions={{
              initialFocus: false,
              returnFocusOnDeactivate: false,
              onDeactivate: () => setMenuAnchor(undefined),
              clickOutsideDeactivates: true,
              isKeyForward: (evt: KeyboardEvent) => evt.key === 'ArrowDown',
              isKeyBackward: (evt: KeyboardEvent) => evt.key === 'ArrowUp',
              escapeDeactivates: stopPropagation,
            }}
          >
            <Menu>
              <Box direction="Column" gap="100" style={{ padding: config.space.S100 }}>
                {mx && (
                  <MenuItem onClick={() => clearCacheAndReload(mx)} size="300" radii="300">
                    <Text as="span" size="T300" truncate>
                      Clear Cache and Reload
                    </Text>
                  </MenuItem>
                )}
                <MenuItem
                  onClick={() => {
                    if (mx) {
                      logoutClient(mx);
                      return;
                    }
                    clearLoginData();
                  }}
                  size="300"
                  radii="300"
                  variant="Critical"
                  fill="None"
                >
                  <Text as="span" size="T300" truncate>
                    Logout
                  </Text>
                </MenuItem>
              </Box>
            </Menu>
          </FocusTrap>
        }
      />
    </IconButton>
  );
}

type RecoverMatrixClient = (trigger: string) => Promise<void>;

async function recoverFromRouteCMatrixFacadeTokenLoss({
  oysterunSession,
  recoverMatrixClient,
  trigger,
}: {
  oysterunSession: Session | undefined;
  recoverMatrixClient: RecoverMatrixClient;
  trigger: string;
}) {
  await recordOysterunRouteCClientAuthLossDiagnostic({
    session: oysterunSession,
    trigger,
  }).catch((err) => {
    console.warn('Route C auth-loss diagnostic failed', err);
  });
  await recoverMatrixClient(trigger);
}

const useLogoutListener = (
  mx: MatrixClient | undefined,
  oysterunSession: Session | undefined,
  recoverMatrixClient: RecoverMatrixClient
) => {
  useEffect(() => {
    const handleLogout: HttpApiEventHandlerMap[HttpApiEvent.SessionLoggedOut] = async () => {
      try {
        await recoverFromRouteCMatrixFacadeTokenLoss({
          oysterunSession,
          recoverMatrixClient,
          trigger: 'matrix_sdk_session_logged_out',
        });
      } catch (err) {
        console.warn('Route C Matrix facade-token recovery failed', err);
        if (redirectToOysterunCapacitorBootstrapAfterWebChatAuthLoss()) return;
        window.location.reload();
      }
    };

    mx?.on(HttpApiEvent.SessionLoggedOut, handleLogout);
    return () => {
      mx?.removeListener(HttpApiEvent.SessionLoggedOut, handleLogout);
    };
  }, [mx, oysterunSession, recoverMatrixClient]);
};

function RouteCMatrixRecoveryDebugTriggers({
  matrixClientRunning,
  oysterunSession,
  recoverMatrixClient,
  roomEntryReady,
}: {
  matrixClientRunning: boolean;
  oysterunSession: Session | undefined;
  recoverMatrixClient: RecoverMatrixClient;
  roomEntryReady: boolean;
}) {
  const debugTriggerEnabled = isOysterunRouteCMatrixRecoveryDebugTriggerEnabled();
  const triggerRecovery = useCallback(
    (triggerKind: OysterunRouteCMatrixRecoveryDebugTriggerKind) => {
      if (!isOysterunRouteCMatrixRecoveryDebugTriggerEnabled()) return;
      const detail = buildOysterunRouteCMatrixRecoveryDebugDetail(triggerKind);
      recordOysterunRouteCMatrixRecoveryTriggerProof({
        status: 'visible_debug_trigger_selected',
        trigger_kind: triggerKind,
        source: detail.source,
        same_url: detail.sameUrl,
        force_recovery: detail.force_recovery,
        matrix_client_running_before_recovery: matrixClientRunning,
        room_entry_ready_before_recovery: roomEntryReady,
      });
      if (triggerKind === 'debug_visible_notification_resume_fallback') {
        window.dispatchEvent(new CustomEvent(ROUTEC_MATRIX_RECOVERY_EVENT, { detail }));
        return;
      }
      void recoverFromRouteCMatrixFacadeTokenLoss({
        oysterunSession,
        recoverMatrixClient,
        trigger: triggerKind,
      }).catch((err) => {
        recordOysterunRouteCMatrixRecoveryTriggerProof({
          status: 'visible_debug_trigger_recovery_failed',
          trigger_kind: triggerKind,
          error_name: err instanceof Error ? err.name : 'unknown',
          error_message: err instanceof Error ? err.message : String(err),
        });
        console.warn('Route C debug-visible Matrix facade recovery failed', err);
      });
    },
    [matrixClientRunning, oysterunSession, recoverMatrixClient, roomEntryReady]
  );

  if (!debugTriggerEnabled) return null;

  return (
    <Box
      direction="Column"
      gap="200"
      data-testid="oysterun-routec-matrix-recovery-debug-triggers"
      data-oysterun-clean-session-testid="oysterun-clean-session-matrix-recovery-debug-triggers"
      data-oysterun-routec-matrix-recovery-debug-gate={ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM}
      data-oysterun-clean-session-matrix-recovery-debug-gate={
        ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM
      }
      data-oysterun-routec-matrix-recovery-debug-source="local-origin-query-param"
      data-oysterun-clean-session-matrix-recovery-debug-source="local-origin-query-param"
      data-oysterun-dashboard-auth-cleared="false"
      data-oysterun-local-storage-cleared="false"
      data-oysterun-matrix-token-mutated="false"
      data-oysterun-synthetic-service-worker-message-used="false"
      style={{
        position: 'fixed',
        right: 16,
        bottom: 16,
        zIndex: 10,
        padding: 12,
        background: 'var(--bg-surface)',
        border: '1px solid var(--border)',
        borderRadius: 6,
      }}
    >
      <button
        type="button"
        data-testid="oysterun-routec-notification-resume-debug-trigger"
        data-oysterun-clean-session-testid="oysterun-clean-session-notification-resume-debug-trigger"
        data-oysterun-trigger-kind="debug_visible_notification_resume_fallback"
        onClick={() => triggerRecovery('debug_visible_notification_resume_fallback')}
      >
        Resume chat
      </button>
      <button
        type="button"
        data-testid="oysterun-routec-facade-token-recovery-debug-trigger"
        data-oysterun-clean-session-testid="oysterun-clean-session-facade-token-recovery-debug-trigger"
        data-oysterun-trigger-kind="debug_visible_matrix_facade_recovery"
        onClick={() => triggerRecovery('debug_visible_matrix_facade_recovery')}
      >
        Recover Matrix
      </button>
    </Box>
  );
}

type ClientRootProps = {
  children: ReactNode;
};

const ROUTEC_SESSION_TRANSITION_TIMEOUT_MS = 20_000;

async function waitForSessionTransitionVerificationDelay(
  delayMs: number,
  signal: AbortSignal
): Promise<void> {
  if (delayMs <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      window.clearTimeout(timeout);
      reject(new DOMException('Session transition replaced.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

class RouteCSessionTokenRejectedError extends Error {}

// P408 (Owner Q2 A): an unwarmed Session is shown only after its first network
// sync (SYNCING), never its older device copy first; the current Chat stays
// until then. A rejected (reused) token ends the wait so the caller can acquire
// a new one.
async function waitForSyncedMatrixBinding(
  mx: MatrixClient,
  roomId: string,
  signal: AbortSignal
): Promise<void> {
  const ready = () => mx.getSyncState() === 'SYNCING' && Boolean(mx.getRoom(roomId));
  if (ready()) return;
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('The destination Session did not become ready in time.'));
    }, ROUTEC_SESSION_TRANSITION_TIMEOUT_MS);
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Session transition replaced.', 'AbortError'));
    };
    const onLoggedOut = () => {
      cleanup();
      reject(new RouteCSessionTokenRejectedError('The destination Session token was rejected.'));
    };
    const onSync = (_state: string, _previousState: string | null, data?: { error?: Error }) => {
      if (isStoppedSessionForbiddenSyncError(data?.error)) {
        cleanup();
        reject(new RouteCSessionTokenRejectedError('The destination Session token was rejected.'));
        return;
      }
      if (!ready()) return;
      cleanup();
      resolve();
    };
    const cleanup = () => {
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      mx.removeListener('sync', onSync);
      mx.removeListener(HttpApiEvent.SessionLoggedOut, onLoggedOut);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    mx.on('sync', onSync);
    mx.on(HttpApiEvent.SessionLoggedOut, onLoggedOut);
    onSync();
  });
}

// P408: a warm client that waited for its turn to sync (Direct Host address)
// is shown after its next answer, so the switch still shows the latest once.
async function waitForNextSync(mx: MatrixClient, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('The destination Session did not become ready in time.'));
    }, ROUTEC_SESSION_TRANSITION_TIMEOUT_MS);
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Session transition replaced.', 'AbortError'));
    };
    const onSync = (state: string) => {
      if (state !== 'SYNCING') return;
      cleanup();
      resolve();
    };
    const cleanup = () => {
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      mx.removeListener('sync', onSync);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    mx.on('sync', onSync);
  });
}

type WarmSessionClient = {
  mx: MatrixClient;
  bootstrap: OysterunMatrixBootstrapResponse;
  session: Session;
  onLoggedOut: () => void;
};

type TransitionNavigation = {
  commit?: () => void;
  rollback?: () => void;
  // P400: the Session being left was just stopped; its client is not kept warm.
  retireSource?: boolean;
  // P463: same Session, fresh client (Restart, Resume); `path` is where it opens.
  rebind?: { path: string };
};

type SessionTransitionAction =
  | { type: 'begin'; intentId: number; targetSessionId: string; source: string }
  | { type: 'prepared' | 'commit' | 'cancel'; intentId: number }
  | { type: 'fail'; intentId: number; error: string };

const typedSessionTransitionReducer = sessionTransitionReducer as React.Reducer<
  ReturnType<typeof createSessionTransitionState>,
  SessionTransitionAction
>;

export function ClientRoot({ children }: ClientRootProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  // P289 / R1027-OW7: a Chat entered in-app never shows the full Oysterun
  // transition screen; its loading stays inside the Chat layout.
  const loadingInLayout = hasOysterunInAppNavigation() && !location.state?.oysterunStartupChat;
  const [oysterunSession, setOysterunSession] = useState<Session>();
  const [transitionMx, setTransitionMx] = useState<MatrixClient>();
  const [transitionState, dispatchTransition] = useReducer(
    typedSessionTransitionReducer,
    getOysterunHostSessionIdFromPathname(window.location.pathname) ?? '',
    createSessionTransitionState
  );
  const transitionIntentRef = useRef(0);
  const transitionControllerRef = useRef<AbortController>();
  // P408 (Owner Q1 A): the 5 most recently left Sessions keep their clients.
  const warmPoolRef = useRef<WarmSessionClientPool<WarmSessionClient>>();
  warmPoolRef.current ??= createWarmSessionClientPool<WarmSessionClient>({
    retire: (entry) => {
      entry.mx.removeListener(HttpApiEvent.SessionLoggedOut, entry.onLoggedOut);
      retireClient(entry.mx);
    },
  });
  const warmPool = warmPoolRef.current;
  const transitionRetryRef = useRef<{
    sessionId: string;
    source: string;
    rebind?: TransitionNavigation['rebind'];
  }>();
  const [clientGeneration, setClientGeneration] = useState(0);
  // P463: the old client has stopped, so the Chat stays off screen until the new
  // one commits; a failure stays here until Retry or leaving for another Session.
  const [rebindState, setRebindState] = useState<{ error?: Error }>();
  const baseUrl = oysterunSession?.baseUrl ?? window.location.origin;
  const userId = oysterunSession?.userId ?? '@oysterun-routec-bootstrap:oysterun.local';
  const roomEntryBinding = getOysterunRouteCRoomEntryBindingProof();
  const hostSessionId = roomEntryBinding.host_session_id;
  const matrixRoomId = roomEntryBinding.matrix_room_id;

  // P491 correction 3: one rule for every way a Session is opened.
  const retireStoppedSessionOpen = useCallback(
    (targetSessionId: string) => {
      const sessionData = getOysterunSessionDataSnapshot();
      if (sessionData.core_status !== 'ready') return false;
      return retireStoppedSessionTarget({
        rows: sessionData.session_rows,
        sessionId: targetSessionId,
        forgetToken: forgetOysterunMatrixSessionToken,
        forgetCommitted: (sessionId: string) => {
          if (getOysterunCurrentMatrixBootstrap()?.binding.host_session_id === sessionId) {
            resetOysterunMatrixBootstrap('stopped_session_open');
          }
        },
        dropWarmClient: (sessionId: string) => warmPool.drop(sessionId, 'stopped_session_open'),
      });
    },
    [warmPool]
  );

  const [loadState, loadMatrix] = useAsyncCallback<MatrixClient, Error, []>(
    useCallback(async () => {
      retireStoppedSessionOpen(getOysterunHostSessionIdFromPathname(window.location.pathname) ?? '');
      const bootstrap = await loadOysterunMatrixBootstrap();
      const session: Session = {
        ...bootstrap.session,
        fallbackSdkStores: false,
      };
      setOysterunSession(session);
      return initClient(session, getOysterunRouteCMatrixCacheScope(bootstrap));
    }, [retireStoppedSessionOpen])
  );
  const mx =
    transitionMx ?? (loadState.status === AsyncStatus.Success ? loadState.data : undefined);
  const [startState, startMatrix] = useAsyncCallback<void, Error, [MatrixClient]>(
    useCallback((m) => startOysterunMatrixClient(m), [])
  );

  const transitionToSession = useCallback(
    (requestedSessionId: string, source = 'switcher', navigation: TransitionNavigation = {}) => {
      const targetSessionId = requestedSessionId.trim();
      const sourceSessionId = getOysterunRouteCRoomEntryBindingProof().host_session_id ?? '';
      const targetPath = targetSessionId
        ? getOysterunHostSessionChatPathForSession(targetSessionId)
        : '';
      const outcome = classifySessionChatNavigationFromUrls({
        committedSessionId: sourceSessionId,
        currentUrl: `${window.location.pathname}${window.location.search}`,
        targetUrl: targetPath,
        source,
        historyPolicy: navigation.commit ? 'pop' : 'push',
      });
      const { rebind } = navigation;
      if (!rebind && outcome === SESSION_CHAT_NAVIGATION_OUTCOMES.NOOP_EQUIVALENT) {
        navigation.rollback?.();
        return;
      }
      // A Session switch supersedes a running client rebuild.
      recoveryFlightRef.current?.abort();
      if (!rebind && outcome !== SESSION_CHAT_NAVIGATION_OUTCOMES.CROSS_SESSION_TRANSITION) {
        navigation.rollback?.();
        return;
      }

      if (mx && !rebind) sessionPhotoReads(mx).setPaused(true);
      transitionControllerRef.current?.abort();
      const controller = new AbortController();
      transitionControllerRef.current = controller;
      const intentId = transitionIntentRef.current + 1;
      transitionIntentRef.current = intentId;
      transitionRetryRef.current = { sessionId: targetSessionId, source, rebind };
      dispatchTransition({ type: 'begin', intentId, targetSessionId, source });
      const navigationCountBefore = performance.getEntriesByType('navigation').length;
      const verificationDelayMs = sessionTransitionVerificationDelayMs({
        hostname: window.location.hostname,
        search: window.location.search,
      });
      recordOysterunProof('sessionTransitions', {
        schema_version: 'routec.p217_session_transition.v1',
        stage: 'requested',
        intent_id: intentId,
        source,
        source_session_id: sourceSessionId,
        target_session_id: targetSessionId,
        pathname_before: window.location.pathname,
        app_document_navigation_count: navigationCountBefore,
        verification_delay_ms: verificationDelayMs,
      });

      // A list refresh can publish the stopped row before this Chat mounts or
      // subscribes. Reconcile the current snapshot before consulting either
      // token cache or warm pool, so a stopped Session starts with bootstrap.
      const sessionData = getOysterunSessionDataSnapshot();
      if (sessionData.core_status === 'ready') {
        reconcileStoppedSessionTokens(sessionData.session_rows, {
          forget: forgetOysterunMatrixSessionToken,
          retainLive: (sessionIds) => warmPool.retainLive(sessionIds),
        });
      }
      retireStoppedSessionOpen(targetSessionId);

      // P408: the Session being left keeps its client warm (written to the
      // device copy first); without a usable binding it is stopped.
      const sourceBootstrap = getOysterunCurrentMatrixBootstrap();
      const sourceSession = oysterunSession;
      const leaveSource = () => {
        if (!mx || rebind) return;
        if (
          !navigation.retireSource &&
          // P398: a stopped Session's read-only client is never kept warm.
          sourceBootstrap?.read_only !== true &&
          sourceSessionId &&
          sourceBootstrap?.binding.host_session_id === sourceSessionId &&
          sourceSession &&
          mx.clientRunning
        ) {
          const onLoggedOut = () => {
            forgetOysterunMatrixSessionToken(sourceSessionId);
            warmPool.drop(sourceSessionId, 'token_rejected');
          };
          mx.on(HttpApiEvent.SessionLoggedOut, onLoggedOut);
          saveClientCopy(mx);
          setClientBackground(mx, true);
          warmPool.park(sourceSessionId, {
            mx,
            bootstrap: sourceBootstrap,
            session: sourceSession,
            onLoggedOut,
          });
          return;
        }
        retireClient(mx);
      };

      const commitTarget = (
        bootstrap: OysterunMatrixBootstrapResponse,
        nextSession: Session,
        targetMx: MatrixClient,
        warmHit: boolean
      ) => {
        const sourceSyncListeners = mx?.listenerCount('sync') ?? 0;
        const destinationSyncListeners = targetMx.listenerCount('sync');
        leaveSource();
        sessionPhotoReads(targetMx).setPaused(false);
        rebuildOnSessionPageRef.current = false;
        commitOysterunMatrixSessionBootstrap(bootstrap, targetSessionId);
        flushSync(() => {
          setOysterunSession(nextSession);
          setTransitionMx(targetMx);
          setLoading(false);
          // The room ID is the same, so the mounted Chat must start over itself.
          if (rebind) setClientGeneration((generation) => generation + 1);
          setRebindState(undefined);
          dispatchTransition({ type: 'commit', intentId });
        });
        if (navigation.commit) {
          navigation.commit();
        } else if (rebind) {
          navigate(rebind.path, { replace: true });
        } else {
          const destinationPath = getOysterunHostSessionChatPathForSession(targetSessionId);
          const verificationSearch = verificationDelayMs
            ? `?${OYSTERUN_SESSION_TRANSITION_VERIFICATION_DELAY_PARAM}=${verificationDelayMs}`
            : '';
          navigate(`${destinationPath}${verificationSearch}`);
        }
        recordOysterunProof('sessionTransitions', {
          schema_version: 'routec.p217_session_transition.v1',
          stage: 'committed',
          intent_id: intentId,
          source,
          source_session_id: sourceSessionId,
          target_session_id: targetSessionId,
          matrix_room_id: bootstrap.binding.matrix_room_id,
          matrix_user_id: bootstrap.binding.matrix_user_id,
          warm_client_used: warmHit,
          warm_session_count: warmPool.size,
          source_matrix_client_kept_warm: Boolean(sourceSessionId && warmPool.has(sourceSessionId)),
          source_matrix_client_stopped: mx ? !mx.clientRunning : true,
          destination_matrix_client_running: targetMx.clientRunning,
          source_sync_listener_count_before_teardown: sourceSyncListeners,
          destination_sync_listener_count_at_commit: destinationSyncListeners,
          app_document_navigation_count_before: navigationCountBefore,
          app_document_navigation_count_after: performance.getEntriesByType('navigation').length,
          full_document_navigation_requested: false,
          url_committed_after_binding_ready: true,
          last_intent_owned_commit: transitionIntentRef.current === intentId,
        });
      };

      // P463: both clients of one Session would share its local store, so the
      // old one stops before the new one starts.
      if (rebind) {
        if (mx) retireClient(mx);
        setRebindState({});
      }

      // P408 requirement 1 (Owner Q1 A): a warm Session is shown at once, with
      // no token request, no new client and no network round trip.
      const warm = warmPool.take(targetSessionId);
      if (warm) {
        const usable = isWarmSessionClientUsable({
          clientRunning: warm.mx.clientRunning,
          syncState: warm.mx.getSyncState(),
          hasRoom: Boolean(warm.mx.getRoom(warm.bootstrap.binding.matrix_room_id)),
        });
        if (!usable) {
          warm.mx.removeListener(HttpApiEvent.SessionLoggedOut, warm.onLoggedOut);
          retireClient(warm.mx);
        } else if (verificationDelayMs <= 0 && !isClientSyncBehind(warm.mx)) {
          warm.mx.removeListener(HttpApiEvent.SessionLoggedOut, warm.onLoggedOut);
          setClientBackground(warm.mx, false);
          dispatchTransition({ type: 'prepared', intentId });
          commitTarget(warm.bootstrap, warm.session, warm.mx, true);
          if (warm.mx.getSyncState() === 'RECONNECTING') warm.mx.retryImmediately();
          return;
        } else {
          // Behind on its sync turn, or the local verification delay: the async path below.
          warmPool.park(targetSessionId, warm);
        }
      }

      void (async () => {
        let candidateMx: MatrixClient | undefined;
        // P508: the whole pending switch has one deadline (the local verification delay is not part of it).
        let deadline: ReturnType<typeof createSessionSwitchDeadline> | undefined;
        try {
          await waitForSessionTransitionVerificationDelay(verificationDelayMs, controller.signal);
          deadline = createSessionSwitchDeadline(controller.signal);
          const switchSignal = deadline.signal;
          const delayedWarm = warmPool.take(targetSessionId);
          if (delayedWarm) {
            if (controller.signal.aborted || transitionIntentRef.current !== intentId) {
              warmPool.park(targetSessionId, delayedWarm);
              throw new DOMException('Session transition replaced.', 'AbortError');
            }
            delayedWarm.mx.removeListener(HttpApiEvent.SessionLoggedOut, delayedWarm.onLoggedOut);
            const behind = isClientSyncBehind(delayedWarm.mx);
            setClientBackground(delayedWarm.mx, false);
            if (behind) {
              try {
                await waitForNextSync(delayedWarm.mx, switchSignal);
              } catch (err) {
                warmPool.park(targetSessionId, delayedWarm);
                setClientBackground(delayedWarm.mx, true);
                throw err;
              }
            }
            dispatchTransition({ type: 'prepared', intentId });
            commitTarget(delayedWarm.bootstrap, delayedWarm.session, delayedWarm.mx, true);
            return;
          }
          // P408 requirements 3-4: a reused token needs only the catch-up
          // sync; a rejected one is replaced once.
          let bootstrap: OysterunMatrixBootstrapResponse | undefined;
          let nextSession: Session | undefined;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            // P508: one retry, and a new attempt on a connection path change, within the deadline.
            const acquired: OysterunMatrixBootstrapResponse = await requestWithSwitchRetry({
              request: (attemptSignal: AbortSignal) =>
                acquireOysterunMatrixBootstrap(targetSessionId, attemptSignal),
              signal: switchSignal,
              subscribeConnection: subscribeManagedHostConnectionStatus,
            });
            bootstrap = acquired;
            if (controller.signal.aborted || transitionIntentRef.current !== intentId) {
              throw new DOMException('Session transition replaced.', 'AbortError');
            }
            nextSession = { ...acquired.session, fallbackSdkStores: false };
            const sessionForClient = nextSession;
            // A client that finishes starting after the deadline is stopped at once.
            candidateMx = await untilAborted(
              (async () => {
                const client = await initClient(
                  sessionForClient,
                  getOysterunRouteCMatrixCacheScope(acquired)
                );
                if (switchSignal.aborted) {
                  retireClient(client);
                  throw new DOMException('Session transition replaced.', 'AbortError');
                }
                candidateMx = client;
                await startOysterunMatrixClient(client);
                return client;
              })(),
              switchSignal
            );
            try {
              await waitForSyncedMatrixBinding(
                candidateMx,
                bootstrap.binding.matrix_room_id,
                switchSignal
              );
              break;
            } catch (err) {
              if (!(err instanceof RouteCSessionTokenRejectedError) || attempt > 0) throw err;
              retireClient(candidateMx);
              candidateMx = undefined;
              forgetOysterunMatrixSessionToken(targetSessionId);
            }
          }
          if (!bootstrap || !nextSession || !candidateMx) {
            throw new Error('The destination Session could not be opened.');
          }
          if (controller.signal.aborted || transitionIntentRef.current !== intentId) {
            throw new DOMException('Session transition replaced.', 'AbortError');
          }
          dispatchTransition({ type: 'prepared', intentId });
          commitTarget(bootstrap, nextSession, candidateMx, false);
        } catch (caught) {
          if (candidateMx) retireClient(candidateMx);
          // P508: the deadline ending the wait is a failure with Retry, not a replaced switch.
          const err =
            deadline?.expired() && transitionIntentRef.current === intentId
              ? new SessionSwitchDeadlineError()
              : caught;
          if (transitionIntentRef.current !== intentId) {
            recordOysterunProof('sessionTransitions', {
              schema_version: 'routec.p217_session_transition.v1',
              stage: 'cancelled',
              intent_id: intentId,
              source,
              source_session_id: sourceSessionId,
              target_session_id: targetSessionId,
              cancellation_reason: 'superseded_by_newer_intent',
              current_intent_id: transitionIntentRef.current,
              destination_matrix_client_stopped: candidateMx ? !candidateMx.clientRunning : true,
              destination_url_committed: false,
              app_document_navigation_count: performance.getEntriesByType('navigation').length,
            });
            return;
          }
          if (mx && !rebind) sessionPhotoReads(mx).setPaused(false);
          if (err instanceof DOMException && err.name === 'AbortError') {
            dispatchTransition({ type: 'cancel', intentId });
            return;
          }
          const rawMessage = err instanceof Error ? err.message : 'Could not switch Session.';
          // P508: a lost or unanswered request reads as such; an answer from the Host keeps its own message.
          const message = readableSessionSwitchError(err) ?? rawMessage;
          // P482: the message and status tell authentication, not-permitted and
          // connection errors apart; the sanitizer bounds and scrubs the message.
          const errorStatus = (err as { httpStatus?: unknown; status?: unknown } | null) ?? null;
          const statusCode = [errorStatus?.httpStatus, errorStatus?.status].find(
            (value): value is number => Number.isInteger(value)
          );
          recordManagedHostBrowserDiagnostic({
            event_type: 'session_switch_failed',
            error_name: err instanceof Error ? err.name : 'UnknownError',
            error_message: rawMessage,
            status_code: statusCode,
            switch_source: source,
          });
          dispatchTransition({ type: 'fail', intentId, error: message });
          if (rebind) setRebindState({ error: new Error(message) });
          navigation.rollback?.();
          recordOysterunProof('sessionTransitions', {
            schema_version: 'routec.p217_session_transition.v1',
            stage: 'rolled_back',
            intent_id: intentId,
            source,
            source_session_id: sourceSessionId,
            target_session_id: targetSessionId,
            error_name: err instanceof Error ? err.name : 'unknown',
            error_message: rawMessage,
            shown_message: message,
            source_matrix_client_running: mx?.clientRunning === true,
            destination_url_committed: false,
            app_document_navigation_count: performance.getEntriesByType('navigation').length,
          });
        } finally {
          deadline?.dispose();
        }
      })();
    },
    [mx, navigate, oysterunSession, warmPool]
  );

  const confirmDraftLeave = useConfirmOysterunDraftLeave();
  const shouldBlockTransition = useCallback(
    ({ nextLocation }: { nextLocation: { pathname: string; search: string } }) =>
      shouldBlockSessionHistoryTransition({
        committedSessionId: getOysterunRouteCRoomEntryBindingProof().host_session_id ?? '',
        nextPathname: nextLocation.pathname,
        nextSearch: nextLocation.search,
        currentPathname: location.pathname,
        currentSearch: location.search,
      }),
    [location.pathname, location.search]
  );
  const onTransitionBlocked = useCallback(
    ({
      commit,
      rollback,
      location: nextLocation,
    }: {
      commit: () => void;
      rollback: () => void;
      location: { pathname: string };
    }) => {
      const targetSessionId = getOysterunHostSessionIdFromPathname(nextLocation.pathname);
      if (!targetSessionId) {
        commit();
        return;
      }
      transitionToSession(targetSessionId, 'browser_history', {
        commit,
        rollback,
      });
    },
    [transitionToSession]
  );
  useOysterunTransitionBlocker(shouldBlockTransition, onTransitionBlocked);

  const retrySessionTransition = useCallback(() => {
    const retry = transitionRetryRef.current;
    if (retry) {
      transitionToSession(retry.sessionId, `${retry.source}_retry`, { rebind: retry.rebind });
    }
  }, [transitionToSession]);
  useEffect(() => {
    setOysterunSessionRebind((sessionId, path) =>
      transitionToSession(sessionId, 'session_reopened', { rebind: { path } })
    );
    return () => setOysterunSessionRebind(null);
  }, [transitionToSession]);

  useEffect(
    () => () => {
      transitionControllerRef.current?.abort();
    },
    []
  );

  // P408 requirement 2: a warm client goes when its Session is no longer live,
  // and every warm client goes with this Chat page.
  useEffect(() => {
    const unsubscribe = subscribeOysterunSessionData((view) => {
      if (view.core_status !== 'ready') return;
      reconcileStoppedSessionTokens(view.session_rows, {
        forget: forgetOysterunMatrixSessionToken,
        retainLive: (sessionIds) => warmPool.retainLive(sessionIds),
      });
    });
    return () => {
      unsubscribe();
      warmPool.clear('client_root_unmount');
    };
  }, [warmPool]);

  const syncStateRef = useRef<{ state: string | null; reconnectingSinceMs: number | null }>({
    state: null,
    reconnectingSinceMs: null,
  });
  const resetSyncState = useCallback(() => {
    syncStateRef.current = { state: null, reconnectingSinceMs: null };
  }, []);
  // A retired client is no client: a rebuild that was given up leaves it
  // as the page's client until the next one is ready.
  const retiredClientsRef = useRef(new WeakSet<MatrixClient>());
  const rebuildOnSessionPageRef = useRef(false);
  // A rebuild that was given up still finishes its client later; it is also
  // the load result, so it must stay retired and is never restarted
  // (VM-P454 r1111 2026-11-03: the page kept it and never rebuilt again).
  const discardClient = (client: MatrixClient) => {
    retireClient(client);
    retiredClientsRef.current.add(client);
  };

  // One rebuild at a time: a second request joins the running one, and a
  // rebuild that was superseded (Session switch, page left) stops the client
  // it built, so two clients never stay alive. Only the Matrix facade token
  // is fetched again; the dashboard sign-in is kept (P437).
  const recoverRunRef = useRef<(trigger: string, isCurrent: () => boolean) => Promise<void>>();
  recoverRunRef.current = async (trigger, isCurrent) => {
    // A Host page has no Session to rebuild for, and after a Host restart every client here,
    // warm ones too, holds a dead token. They stop quietly; Chat builds a new client when opened.
    if (!hasOysterunHostSessionRoute()) {
      rebuildOnSessionPageRef.current = true;
      try {
        if (mx) {
          retiredClientsRef.current.add(mx);
          retireClient(mx);
        }
        warmPool.clear('host_page_client_retired');
      } catch (err) {
        console.warn('Route C Matrix client retirement failed', err);
      }
      void expireOysterunHostSessionIfRejected();
      return;
    }
    rebuildOnSessionPageRef.current = false;
    resetOysterunMatrixBootstrap(trigger);
    if (mx) {
      retireClient(mx);
      retiredClientsRef.current.add(mx);
    }
    // The retired client's own STOPPED must not count for the next client
    // (VM-P447 2026-11-03: every automatic retry rebuilt the new client).
    resetSyncState();
    setLoading(true);
    const nextMx = await loadMatrix();
    if (!isCurrent()) {
      discardClient(nextMx);
      return;
    }
    await startMatrix(nextMx);
    if (!isCurrent()) {
      discardClient(nextMx);
      return;
    }
    setTransitionMx(nextMx);
  };
  const recoveryFlightRef = useRef<ReturnType<typeof createRouteCSingleFlightRecovery<void>>>();
  recoveryFlightRef.current ??= createRouteCSingleFlightRecovery<void>(
    (trigger, isCurrent) =>
      (recoverRunRef.current as NonNullable<typeof recoverRunRef.current>)(trigger, isCurrent),
    { timeoutMs: ROUTEC_RECOVERY_TIMEOUT_MS }
  );
  const recoveryFlight = recoveryFlightRef.current;
  const recoverMatrixClient = useCallback(
    (trigger: string) => recoveryFlight.run(trigger),
    [recoveryFlight]
  );
  useEffect(() => () => recoveryFlight.abort(), [recoveryFlight]);

  useLogoutListener(mx, oysterunSession, recoverMatrixClient);

  // Back on the retired client's Session. Opening another Session is a Session transition.
  useEffect(() => {
    if (!rebuildOnSessionPageRef.current) return;
    if (getOysterunHostSessionIdFromPathname(location.pathname) !== hostSessionId) return;
    recoverMatrixClient('retired_client_reopened').catch((err: Error) => {
      console.warn('Route C retired client rebuild failed', err);
      setRoomEntryFailure(err instanceof Error ? err : new Error(String(err)));
    });
  }, [hostSessionId, location.pathname, recoverMatrixClient]);

  useEffect(() => {
    if (loadState.status === AsyncStatus.Idle) {
      loadMatrix();
    }
  }, [loadState, loadMatrix]);

  useEffect(() => {
    if (mx && !mx.clientRunning && !retiredClientsRef.current.has(mx)) {
      startMatrix(mx);
    }
  }, [mx, startMatrix]);

  // Sync state belongs to one client: a new client starts with its own. A
  // rebuilt client can finish its first sync before this page listens to it.
  useEffect(() => {
    resetSyncState();
    if (!mx || retiredClientsRef.current.has(mx)) return;
    const state = mx.getSyncState();
    syncStateRef.current.state = state;
    if (state === 'RECONNECTING') syncStateRef.current.reconnectingSinceMs = Date.now();
    if (state === 'PREPARED' || state === 'SYNCING') setLoading(false);
  }, [mx, resetSyncState]);
  useSyncState(
    mx,
    useCallback((state) => {
      const sync = syncStateRef.current;
      if (state !== 'RECONNECTING') sync.reconnectingSinceMs = null;
      else if (sync.reconnectingSinceMs === null) sync.reconnectingSinceMs = Date.now();
      sync.state = state;
      if (state === 'PREPARED') {
        setLoading(false);
      }
    }, [])
  );

  const boundMatrixRoom = mx && matrixRoomId ? mx.getRoom(matrixRoomId) : undefined;
  const boundMatrixTimelineUsable = isRouteCRoomEntryTimelineUsable(boundMatrixRoom, matrixRoomId);
  const roomEntryReady = Boolean(
    mx &&
      !loading &&
      hostSessionId &&
      matrixRoomId &&
      boundMatrixRoom &&
      roomEntryBinding.matrix_room_ready &&
      boundMatrixTimelineUsable
  );

  // P398 (Owner Q10 a/b): the open Session stopped elsewhere, or from one of its
  // sub-pages, becomes its read-only Chat in place (a new read-only client); on
  // one of its sub-pages the page returns to that Chat (the sidebar stop does
  // the same). Chat pages hold only running rows, so a stopped Session leaves
  // the list; a Session never seen running here (just started) is left alone.
  // Seen-running is kept per Session across reconnects (roomEntryReady), so a
  // stop during a reconnect is not missed.
  const p398SeenRunningSessionRef = useRef<string | null>(null);
  // P493: the reverse. The shown read-only Chat's Session resumed elsewhere (CLI,
  // Host API, another page or device): the Host pushes it as a running row and
  // the Chat becomes live in place (a new client with a live token, composer back).
  const readOnlyResumeWatchRef = useRef<ReturnType<typeof createReadOnlyResumeWatch>>();
  readOnlyResumeWatchRef.current ??= createReadOnlyResumeWatch();
  const readOnlyResumeWatch = readOnlyResumeWatchRef.current;
  useEffect(() => {
    return subscribeOysterunSessionData((view) => {
      if (view.core_status !== 'ready' || !hostSessionId || !roomEntryReady) return;
      if (isOysterunCurrentChatReadOnly()) {
        if (
          readOnlyResumeWatch.shouldRebuild({
            readOnly: true,
            sessionId: hostSessionId,
            rows: view.session_rows,
          })
        ) {
          recoverMatrixClient('p493_read_only_session_resumed').catch(() => undefined);
        }
        return;
      }
      readOnlyResumeWatch.reset();
      const row = view.session_rows.find((entry) => entry.session_id === hostSessionId);
      if (row?.kind === 'running') {
        p398SeenRunningSessionRef.current = hostSessionId;
        return;
      }
      if (p398SeenRunningSessionRef.current !== hostSessionId) return;
      p398SeenRunningSessionRef.current = null;
      // A stop from this Chat page jumps to the next live Session instead (P400).
      if (consumeOysterunSessionStopJump(hostSessionId)) return;
      const { pathname } = window.location;
      const page = classifyPostStopPage({
        stoppedSessionId: hostSessionId,
        currentSessionId: hostSessionId,
        pageSessionId: getOysterunHostSessionIdFromPathname(pathname),
        pageSurface: getOysterunCleanSessionSurfaceFromPathname(pathname),
        chatClientPage: !pathname.startsWith('/app/'),
      });
      if (page === 'subpage') navigate(getOysterunHostSessionChatPathForSession(hostSessionId));
      recoverMatrixClient('p398_open_session_stopped').catch(() => undefined);
    });
  }, [hostSessionId, navigate, readOnlyResumeWatch, recoverMatrixClient, roomEntryReady]);

  // P493: back in the foreground or the page visible again, a read-only Chat asks
  // the Host once whether its Session is live (a push may have been missed while
  // the App was suspended). A stopped Session answers 404 and nothing changes.
  // One read per foreground: subscribeOysterunAppForeground also covers the browser.
  useEffect(() => {
    if (!hostSessionId || !roomEntryReady) return undefined;
    const recheck = () => {
      if (!isOysterunCurrentChatReadOnly()) return;
      getOysterunRouteCHostSessionStatus()
        .then((status) => {
          if (
            isOysterunCurrentChatReadOnly() &&
            readOnlyResumeWatch.shouldRebuildFromHostStatus({
              readOnly: true,
              sessionId: hostSessionId,
              status,
            })
          ) {
            recoverMatrixClient('p493_read_only_session_live_on_recheck').catch(() => undefined);
          }
        })
        .catch(() => undefined);
    };
    return subscribeOysterunAppForeground(recheck);
  }, [hostSessionId, readOnlyResumeWatch, recoverMatrixClient, roomEntryReady]);

  const routeCRoomEntryPending = Boolean(hostSessionId) && !roomEntryReady;
  const hostReconnectState = useOysterunHostAuthReconnectState();
  const hostReconnecting = hostReconnectState === 'reconnecting';
  const [roomEntryFailure, setRoomEntryFailure] = useState<Error>();
  const roomEntryState: RouteCRoomEntryState =
    loadState.status === AsyncStatus.Error || startState.status === AsyncStatus.Error
      ? 'matrix_client_error'
      : !matrixRoomId
      ? 'bootstrap_pending'
      : loading || !mx
      ? 'matrix_client_prepared_pending'
      : roomEntryReady
      ? 'bound_room_ready'
      : 'bound_room_missing_after_sync';
  const bootstrapErrorState: RouteCBootstrapErrorState | undefined =
    roomEntryFailure
      ? 'room_entry_timed_out'
      : loadState.status === AsyncStatus.Error
      ? 'host_scoped_bootstrap_failed'
      : startState.status === AsyncStatus.Error
      ? 'matrix_client_start_failed'
      : undefined;
  const bootstrapError =
    roomEntryFailure ??
    (loadState.status === AsyncStatus.Error
      ? loadState.error
      : startState.status === AsyncStatus.Error
      ? startState.error
      : undefined);

  // Owner 2026-11-03 (iPhone App): back in the foreground, the page visible
  // again, the Managed connection or the restarting Host back: a Chat whose
  // room entry is still not ready rebuilds its client once.
  const roomEntryWatchRef = useRef({ pending: false, hasClient: false, boundRoomMissing: false, hostReconnecting: false });
  roomEntryWatchRef.current = {
    pending: routeCRoomEntryPending,
    hasClient: Boolean(mx) && !retiredClientsRef.current.has(mx as MatrixClient),
    boundRoomMissing: roomEntryState === 'bound_room_missing_after_sync',
    hostReconnecting,
  };
  // VM-P454 reproduction 2026-11-03 (3/3): a Chat entered while the Host was
  // down stopped at the homeserver versions check ("Unable to connect to the
  // homeserver") and never asked again after the Host was back. The same
  // signals ask again (only when it has not loaded).
  const [specVersionsReload, setSpecVersionsReload] = useState(0);
  const recoverStuckRoomEntry = useCallback(
    (trigger: string) => {
      setSpecVersionsReload((count) => count + 1);
      const watch = roomEntryWatchRef.current;
      const sync = syncStateRef.current;
      if (
        !routeCRoomEntryNeedsRecovery({
          ...watch,
          periodic: trigger === 'room_entry_auto_retry' || trigger === 'room_entry_transport_restored',
          syncState: sync.state,
          reconnectingSinceMs: sync.reconnectingSinceMs,
          nowMs: Date.now(),
        })
      )
        return;
      recoverMatrixClient(trigger).catch((err: Error) => {
        console.warn('Route C room-entry recovery failed', err);
        setRoomEntryFailure(err instanceof Error ? err : new Error(String(err)));
      });
    },
    [recoverMatrixClient]
  );
  useEffect(() => {
    if (!hostSessionId) return undefined;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') recoverStuckRoomEntry('room_entry_page_visible');
    };
    document.addEventListener('visibilitychange', handleVisibility);
    const app = App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) recoverStuckRoomEntry('room_entry_app_foreground');
    });
    let managedConnected: boolean | undefined;
    const unsubscribeManaged = subscribeManagedHostConnectionStatus(
      (status: { connection_state?: string } | null | undefined) => {
        const connected = status?.connection_state === 'connected';
        if (connected && managedConnected === false) recoverStuckRoomEntry('room_entry_transport_restored');
        managedConnected = connected;
      }
    );
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      void app.then((handle) => handle.remove());
      unsubscribeManaged();
    };
  }, [hostSessionId, recoverStuckRoomEntry]);
  // P437: the restarting Host is back; the Chat enters by itself. Only the
  // change from "reconnecting" counts: "restored" is also the starting value,
  // and a Chat entry rebuilt its first client on it (VM-P447 r1111 2026-11-03).
  const previousHostReconnectStateRef = useRef(hostReconnectState);
  useEffect(() => {
    const previous = previousHostReconnectStateRef.current;
    previousHostReconnectStateRef.current = hostReconnectState;
    if (hostReconnectState === 'restored' && previous === 'reconnecting') {
      recoverStuckRoomEntry('room_entry_host_restored');
    }
  }, [hostReconnectState, recoverStuckRoomEntry]);
  // One overall limit for opening the Chat (bootstrap, client start, first
  // sync, bound room). Past it the existing error with Retry replaces the
  // loading screen. A Host restart is not counted.
  const roomEntryDeadlineRef = useRef<ReturnType<typeof createRouteCRoomEntryDeadline>>();
  roomEntryDeadlineRef.current ??= createRouteCRoomEntryDeadline({
    onTimeout: () => setRoomEntryFailure(new Error('Opening this chat did not finish in time.')),
  });
  const roomEntryDeadline = roomEntryDeadlineRef.current;
  useEffect(() => {
    roomEntryDeadline.update({ pending: routeCRoomEntryPending && !roomEntryFailure, hostReconnecting });
  }, [roomEntryDeadline, routeCRoomEntryPending, roomEntryFailure, hostReconnecting]);
  useEffect(() => () => roomEntryDeadline.stop(), [roomEntryDeadline]);
  // A ready Chat shows no room-entry error, also one that arrives after it
  // became ready (VM-P454 r1113 2026-11-03: a rebuild given up at 30 s
  // reported its failure after the Chat was open, and the error stayed).
  useEffect(() => {
    if (roomEntryReady && roomEntryFailure) setRoomEntryFailure(undefined);
  }, [roomEntryReady, roomEntryFailure]);
  // The error with Retry stays on screen while the Chat tries again by itself.
  const roomEntryErrorShown = Boolean(hostSessionId) && Boolean(bootstrapErrorState) && !roomEntryReady;
  // The window counts from the first error until the Chat is ready again.
  const autoRetryStartedAtRef = useRef<number>();
  if (roomEntryReady) autoRetryStartedAtRef.current = undefined;
  else if (roomEntryErrorShown) autoRetryStartedAtRef.current ??= Date.now();
  useEffect(() => {
    if (!roomEntryErrorShown || hostReconnecting) return undefined;
    const timer = window.setInterval(() => {
      const startedAt = autoRetryStartedAtRef.current ?? Date.now();
      if (Date.now() - startedAt > ROUTEC_ROOM_ENTRY_AUTO_RETRY_WINDOW_MS) {
        window.clearInterval(timer);
        return;
      }
      if (document.visibilityState !== 'visible') return;
      // A client that is still syncing normally is left alone.
      recoverStuckRoomEntry('room_entry_auto_retry');
    }, ROUTEC_ROOM_ENTRY_AUTO_RETRY_MS);
    return () => window.clearInterval(timer);
  }, [roomEntryErrorShown, hostReconnecting, recoverStuckRoomEntry]);
  const retryRoomEntry = useCallback(() => {
    setRoomEntryFailure(undefined);
    setSpecVersionsReload((count) => count + 1);
    roomEntryDeadline.restart();
    recoverMatrixClient('room_entry_retry').catch((err: Error) => {
      console.warn('Route C room-entry recovery failed', err);
      setRoomEntryFailure(err instanceof Error ? err : new Error(String(err)));
    });
  }, [recoverMatrixClient, roomEntryDeadline]);
  const retryBootstrap = roomEntryFailure ? retryRoomEntry : mx ? () => startMatrix(mx) : loadMatrix;
  // P340 8b: open this Chat again once when the Managed Host is back
  // (managed-host-reopen.mjs); a second failure keeps this page.
  const autoReopenedSessionRef = useRef<string>();
  const bootstrapReady =
    loadState.status === AsyncStatus.Success && startState.status === AsyncStatus.Success;
  useEffect(() => {
    if (bootstrapReady) autoReopenedSessionRef.current = undefined;
  }, [bootstrapReady]);
  useEffect(() => {
    const sessionKey = hostSessionId ?? '';
    if (autoReopenedSessionRef.current === sessionKey) return undefined;
    return watchManagedHostReopen({
      error: bootstrapError,
      subscribe: subscribeManagedHostConnectionStatus,
      reopen: () => {
        autoReopenedSessionRef.current = sessionKey;
        retryBootstrap();
      },
    });
  }, [bootstrapError, hostSessionId, retryBootstrap]);
  const redirectingStaleCleanChat =
    Boolean(bootstrapError) &&
    isOysterunCleanSessionAppPath(location.pathname) &&
    isStaleCleanChatBootstrapError(bootstrapError as Error);

  useEffect(() => {
    if (!redirectingStaleCleanChat) return;
    queueOysterunStaleSessionNotice();
    window.location.replace(STALE_CLEAN_SESSION_CHAT_RECOVERY_PATH);
  }, [redirectingStaleCleanChat]);

  useEffect(() => {
    const handleMatrixResume = (event: Event) => {
      const detail =
        event instanceof CustomEvent && typeof event.detail === 'object' && event.detail !== null
          ? (event.detail as { reason?: unknown })
          : {};
      const reason =
        typeof detail.reason === 'string' && detail.reason.trim()
          ? detail.reason.trim()
          : 'service_worker_notification_resume';
      const debugVisibleRecovery = isOysterunRouteCMatrixRecoveryDebugDetail(detail);
      recordOysterunRouteCMatrixRecoveryTriggerProof({
        status: 'matrix_resume_event_received',
        trigger_kind: debugVisibleRecovery
          ? 'debug_visible_notification_resume_fallback'
          : 'service_worker_notification_resume',
        reason,
        same_url: (detail as { sameUrl?: unknown }).sameUrl === true,
        force_recovery: debugVisibleRecovery,
        matrix_client_running_before_recovery: mx?.clientRunning === true,
        room_entry_ready_before_recovery: roomEntryReady,
        real_notificationclick_claimed: !debugVisibleRecovery,
      });
      if (mx?.clientRunning && roomEntryReady && !debugVisibleRecovery) return;
      void recoverMatrixClient(reason).catch((err) => {
        console.warn('Route C Matrix resume recovery failed', err);
      });
    };
    window.addEventListener(ROUTEC_MATRIX_RECOVERY_EVENT, handleMatrixResume);
    return () => {
      window.removeEventListener(ROUTEC_MATRIX_RECOVERY_EVENT, handleMatrixResume);
    };
  }, [mx, recoverMatrixClient, roomEntryReady]);

  useEffect(() => {
    if (!roomEntryReady || !matrixRoomId) return;
    if (isOysterunCleanSessionAppPath(location.pathname)) return;
    // The warm Website route shares this client's retained Chat workspace.
    // Its iframe owns document loading; do not redirect it to a room route.
    if (location.pathname.replace(/\/$/, '') === '/app/browser') return;
    const routeSearch = getOysterunHostSessionRouteSearch();
    if (!routeSearch) return;
    if (!hostSessionId) return;
    const targetSearch = buildRouteCCleanSessionSearchWithHandoff(location.search);
    const targetPath = `${getOysterunHostSessionChatPathForSession(hostSessionId)}${targetSearch}`;
    const currentPath = normalizeRoutePath(location.pathname);
    if (
      isReadyRouteCNonRoomPath(currentPath) &&
      hasMatchingHostSessionRouteSearch(routeSearch, location.search)
    ) {
      return;
    }
    const currentLocation = `${currentPath}${location.search}`;
    if (currentLocation !== targetPath) {
      navigate(targetPath, { replace: true });
    }
  }, [hostSessionId, location.pathname, location.search, matrixRoomId, navigate, roomEntryReady]);

  const oysterunHostPageShown =
    location.pathname.startsWith('/app/') && !/\/chat\/?$/.test(location.pathname);
  // Only that Session's Chat waits for its client; other pages stay usable.
  const rebindOnScreen =
    rebindState && getOysterunHostSessionIdFromPathname(location.pathname) === hostSessionId
      ? rebindState
      : undefined;
  const oysterunDebugConnectionStatusBarShown =
    isOysterunInternalConnectivityStatusBarVisible(location.pathname);

  return (
    <OysterunSessionShellProvider
      currentSessionId={hostSessionId ?? ''}
      onSelectSession={(sessionId, options) => {
        const targetPath = getOysterunHostSessionChatPathForSession(sessionId);
        void confirmDraftLeave(targetPath).then((leave) => {
          if (!leave) return;
          transitionToSession(sessionId, options?.source ?? 'switcher', {
            retireSource: options?.retireSource,
          });
        });
      }}
      transitionPending={
        transitionState.phase === 'acquiring' || transitionState.phase === 'prepared'
      }
      transitionError={transitionState.error}
      transitionOperationId={transitionState.intentId}
      onRetryTransition={retrySessionTransition}
    >
      <AutoDiscovery userId={userId!} baseUrl={baseUrl!}>
        <SpecVersions
          baseUrl={baseUrl!}
          inLayout={loadingInLayout}
          timeoutMs={ROUTEC_SPEC_VERSIONS_TIMEOUT_MS}
          reloadSignal={specVersionsReload}
        >
          <>
            {mx && (
              <OysterunInternalConnectivityStatusBar
                mx={mx}
                debugStatusBarVisible={oysterunDebugConnectionStatusBarShown}
                // R1027-OW21: the Chat's own connection bar belongs to the Chat. A Host page
                // shown while the Chat stays loaded behind it reports only its own connection
                // state, as beta.32 Host pages (which ran no Chat) did.
                originalStatusBar={oysterunHostPageShown ? null : <SyncStatus mx={mx} />}
              />
            )}
            {loading && <ClientRootOptions mx={mx} />}
            <RouteCMatrixRecoveryDebugTriggers
              matrixClientRunning={mx?.clientRunning === true}
              oysterunSession={oysterunSession}
              recoverMatrixClient={recoverMatrixClient}
              roomEntryReady={roomEntryReady}
            />
            {rebindOnScreen?.error ? (
              <ClientRootBootstrapError
                hostSessionId={hostSessionId}
                matrixRoomId={matrixRoomId}
                errorState="host_scoped_bootstrap_failed"
                error={rebindOnScreen.error}
                onRetry={retrySessionTransition}
              />
            ) : rebindOnScreen || redirectingStaleCleanChat ? (
              <ClientRootLoading
                hostSessionId={hostSessionId}
                matrixRoomId={matrixRoomId}
                roomEntryState="bootstrap_pending"
              />
            ) : bootstrapErrorState && bootstrapError ? (
              <ClientRootBootstrapError
                hostSessionId={hostSessionId}
                matrixRoomId={matrixRoomId}
                errorState={bootstrapErrorState}
                error={bootstrapError}
                onRetry={retryBootstrap}
              />
            ) : loading || !mx || routeCRoomEntryPending ? (
              <ClientRootLoading
                hostSessionId={hostSessionId}
                matrixRoomId={matrixRoomId}
                roomEntryState={roomEntryState}
                inLayout={loadingInLayout}
                copy={hostReconnecting ? ROUTEC_ROOM_ENTRY_RECONNECTING_COPY : undefined}
              />
            ) : (
              <RouteCRoomEntryTimelineBoundary
                key={boundMatrixRoom?.roomId ?? 'generic'}
                enabled={Boolean(hostSessionId)}
                room={boundMatrixRoom}
              >
                <MatrixClientProvider key={clientGeneration} value={mx}>
                  <ServerConfigsLoader>
                    {(serverConfigs) => (
                      <CapabilitiesProvider value={serverConfigs.capabilities ?? {}}>
                        <MediaConfigProvider value={serverConfigs.mediaConfig ?? {}}>
                          <AuthMetadataProvider value={serverConfigs.authMetadata}>
                            {children}
                          </AuthMetadataProvider>
                        </MediaConfigProvider>
                      </CapabilitiesProvider>
                    )}
                  </ServerConfigsLoader>
                </MatrixClientProvider>
              </RouteCRoomEntryTimelineBoundary>
            )}
          </>
        </SpecVersions>
      </AutoDiscovery>
    </OysterunSessionShellProvider>
  );
}
