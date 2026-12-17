import { MatrixClient, SyncState } from 'matrix-js-sdk';
import React, { ReactNode, useCallback, useEffect, useState } from 'react';
import {
  type InternalConnectivityStatus,
  deriveInternalConnectivityStatus,
  internalConnectivityStatusText,
} from '../../../connectivity/internal-connectivity-status.mjs';
import {
  getManagedHostConnectionStatus,
  subscribeManagedHostConnectionStatus,
} from '../../../connectivity/managed-host-browser.mjs';
import { useSyncState } from '../app/hooks/useSyncState';
import { SyncStatusMessageBar } from '../app/pages/client/SyncStatus';
import { isOysterunRouteCInternalConnectivityStatusBarEnabled } from './OysterunHostClient';
import { isOysterunAndroidApp } from './device/OysterunDevice';
import './OysterunAndroidChatStatusRows.css';

type EnabledStatusBarProps = {
  mx: MatrixClient;
};

export function OysterunInternalConnectivityStatusMessageBar({
  status,
}: {
  status: InternalConnectivityStatus;
}) {
  return (
    <div
      role="note"
      aria-label="Debug Network Connection Status"
      aria-live="off"
      data-oysterun-p096-internal-connectivity-status="true"
      data-oysterun-debug-network-connection-status="persistent"
      data-oysterun-matrix-state={status.matrix.toLowerCase()}
      data-oysterun-active-path={status.activePath.toLowerCase()}
      data-oysterun-promotion-state={status.promotion.toLowerCase().replace(/ /g, '_')}
      data-oysterun-active-stage={status.stage?.toLowerCase().replace(/ /g, '_') ?? 'none'}
      data-oysterun-last-issue={status.lastIssue?.toLowerCase().replace(/ /g, '_') ?? 'none'}
      data-oysterun-event-driven="true"
      data-oysterun-selected-path-status-read="once_per_webrtc_connection"
      data-oysterun-polling-requests="0"
      data-oysterun-alert-priority="none"
      data-oysterun-focusable-controls="0"
      data-oysterun-private-identifiers-rendered="false"
      data-oysterun-presentation-component="SyncStatusMessageBar"
      data-oysterun-presentation-shell="none"
    >
      <SyncStatusMessageBar
        variant="SurfaceVariant"
        label={internalConnectivityStatusText(status)}
      />
    </div>
  );
}

export function OysterunInternalConnectivityStatusStack({
  originalStatusBar,
  debugStatusBar,
}: {
  originalStatusBar: ReactNode;
  debugStatusBar: ReactNode;
}) {
  return (
    <div
      data-oysterun-connection-status-stack="original_then_debug"
      data-oysterun-original-status-ownership="unchanged"
      data-oysterun-debug-status-position="second"
      data-oysterun-layout-mode="normal_flow"
      data-oysterun-debug-status-flow-rows="1"
      data-oysterun-content-overlap="false"
    >
      {originalStatusBar}
      {debugStatusBar}
    </div>
  );
}

function EnabledInternalConnectivityStatusBar({ mx }: EnabledStatusBarProps) {
  const [syncState, setSyncState] = useState<SyncState | null>(() => mx.getSyncState());
  const [transportStatus, setTransportStatus] = useState<Record<string, unknown>>(() =>
    getManagedHostConnectionStatus()
  );

  useSyncState(
    mx,
    useCallback((current: SyncState) => setSyncState(current), [])
  );

  useEffect(
    () =>
      subscribeManagedHostConnectionStatus(setTransportStatus, {
        includeSelectedWebRtcPath: true,
      }),
    []
  );

  const status = deriveInternalConnectivityStatus({ syncState, transportStatus });
  return <OysterunInternalConnectivityStatusMessageBar status={status} />;
}

type OysterunInternalConnectivityStatusBarProps = {
  mx: MatrixClient;
  originalStatusBar: ReactNode;
  debugStatusBarVisible: boolean;
};

export function isOysterunInternalConnectivityStatusBarVisible(pathname: string) {
  return /\/chat\/?$/.test(pathname);
}

function OysterunInternalConnectivityStatusRows({
  mx,
  originalStatusBar,
  debugStatusBarVisible,
}: OysterunInternalConnectivityStatusBarProps) {
  if (!debugStatusBarVisible || !isOysterunRouteCInternalConnectivityStatusBarEnabled()) {
    return originalStatusBar;
  }
  return (
    <OysterunInternalConnectivityStatusStack
      originalStatusBar={originalStatusBar}
      debugStatusBar={<EnabledInternalConnectivityStatusBar mx={mx} />}
    />
  );
}

// P717: on the Android App's Chat the rows sit below the system status bar
// (OysterunAndroidChatStatusRows.css). iPhone and browsers are unchanged.
export function OysterunInternalConnectivityStatusBar(props: OysterunInternalConnectivityStatusBarProps) {
  const rows = OysterunInternalConnectivityStatusRows(props);
  if (props.debugStatusBarVisible && isOysterunAndroidApp()) {
    return <div className="oysterun-android-chat-status-rows">{rows}</div>;
  }
  return rows;
}
