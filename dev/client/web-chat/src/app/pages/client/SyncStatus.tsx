import { MatrixClient, SyncState } from 'matrix-js-sdk';
import React, { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Box, config, Line, Text } from 'folds';
import { useSyncState } from '../../hooks/useSyncState';
import { ContainerColor } from '../../styles/ContainerColor.css';

export const SYNC_RECONNECT_WARNING_DELAY_MS = 5_000;
export const SYNC_CONNECTION_LOST_DELAY_MS = 30_000;

type StateData = {
  current: SyncState | null;
  previous: SyncState | null | undefined;
  recoveryStartedAt: number | null;
};

type SyncStatusPresentation = {
  variant: 'Warning' | 'Critical';
  label: string;
};

type SyncStatusMessageBarProps = {
  variant: SyncStatusPresentation['variant'] | 'SurfaceVariant';
  label: ReactNode;
};

export function SyncStatusMessageBar({ variant, label }: SyncStatusMessageBarProps) {
  return (
    <Box direction="Column" shrink="No">
      <Box
        className={ContainerColor({ variant })}
        style={{ padding: `${config.space.S100} 0` }}
        alignItems="Center"
        justifyContent="Center"
      >
        <Text size="L400">{label}</Text>
      </Box>
      <Line variant={variant} size="300" />
    </Box>
  );
}

type ManagedMatrixSyncDiagnostic = {
  event_type:
    | 'matrix_sync_state_changed'
    | 'matrix_sync_presentation_started'
    | 'matrix_sync_presentation_cleared';
  sync_state: string;
  previous_sync_state?: string;
  presentation_kind?: string;
  recovery_duration_ms?: number;
};

function recordManagedMatrixSyncDiagnostic(event: ManagedMatrixSyncDiagnostic): void {
  const recorder = (
    window as typeof window & {
      oysterunRecordManagedHostMatrixSyncDiagnostic?: (
        diagnostic: ManagedMatrixSyncDiagnostic
      ) => boolean;
    }
  ).oysterunRecordManagedHostMatrixSyncDiagnostic;
  recorder?.(event);
}

export function isSyncRecovering(current: SyncState | null): boolean {
  return (
    current === SyncState.Catchup ||
    current === SyncState.Reconnecting ||
    current === SyncState.Error
  );
}

export function getSyncStatusPresentation(
  current: SyncState | null,
  recoveryElapsedMs: number
): SyncStatusPresentation | null {
  if (!isSyncRecovering(current) || recoveryElapsedMs < SYNC_RECONNECT_WARNING_DELAY_MS) {
    return null;
  }
  if (recoveryElapsedMs < SYNC_CONNECTION_LOST_DELAY_MS) {
    return { variant: 'Warning', label: 'Reconnecting...' };
  }
  return { variant: 'Critical', label: 'Connection Lost. Still retrying.' };
}

type SyncStatusProps = {
  mx: MatrixClient;
};
export function SyncStatus({ mx }: SyncStatusProps) {
  const [stateData, setStateData] = useState<StateData>(() => {
    const current = mx.getSyncState();
    return {
      current,
      previous: undefined,
      recoveryStartedAt: isSyncRecovering(current) ? Date.now() : null,
    };
  });
  const { current: syncState, previous: previousSyncState, recoveryStartedAt } = stateData;
  const [presentationClock, setPresentationClock] = useState(() => Date.now());
  const priorPresentationRef = useRef<SyncStatusPresentation['variant'] | null>(null);

  const handleSyncState = useCallback(
    (current: SyncState | null, previous: SyncState | null | undefined) => {
      setStateData((s) => {
        if (s.current === current && s.previous === previous) return s;
        return {
          current,
          previous,
          // Update state and its recovery window together so a new recovery
          // cannot render using the previous operation's elapsed time.
          recoveryStartedAt: isSyncRecovering(current) ? s.recoveryStartedAt ?? Date.now() : null,
        };
      });
    },
    []
  );
  useSyncState(mx, handleSyncState);

  useEffect(() => {
    // The SDK may already be recovering on page return, or change between
    // render and subscription. Recheck without bypassing the quiet window.
    handleSyncState(mx.getSyncState(), undefined);
  }, [mx, handleSyncState]);

  useEffect(() => {
    recordManagedMatrixSyncDiagnostic({
      event_type: 'matrix_sync_state_changed',
      sync_state: syncState ?? 'null',
      previous_sync_state: previousSyncState ?? 'null',
    });
  }, [syncState, previousSyncState]);

  useEffect(() => {
    if (recoveryStartedAt === null) return undefined;
    let active = true;
    const updateClock = () => {
      if (active) setPresentationClock(Date.now());
    };
    updateClock();
    const elapsedMs = Math.max(0, Date.now() - recoveryStartedAt);
    const timers = [
      SYNC_RECONNECT_WARNING_DELAY_MS - elapsedMs,
      SYNC_CONNECTION_LOST_DELAY_MS - elapsedMs,
    ]
      .filter((delayMs) => delayMs > 0)
      .map((delayMs) => window.setTimeout(updateClock, delayMs));
    return () => {
      active = false;
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [recoveryStartedAt]);

  const recoveryElapsedMs =
    recoveryStartedAt === null ? 0 : Math.max(0, presentationClock - recoveryStartedAt);
  const presentation = getSyncStatusPresentation(syncState, recoveryElapsedMs);

  useEffect(() => {
    const currentPresentation = presentation?.variant ?? null;
    if (currentPresentation === priorPresentationRef.current) return;
    if (currentPresentation) {
      recordManagedMatrixSyncDiagnostic({
        event_type: 'matrix_sync_presentation_started',
        sync_state: syncState ?? 'null',
        presentation_kind: currentPresentation.toLowerCase(),
        recovery_duration_ms: recoveryElapsedMs,
      });
    } else if (priorPresentationRef.current) {
      recordManagedMatrixSyncDiagnostic({
        event_type: 'matrix_sync_presentation_cleared',
        sync_state: syncState ?? 'null',
        presentation_kind: priorPresentationRef.current.toLowerCase(),
        recovery_duration_ms: recoveryElapsedMs,
      });
    }
    priorPresentationRef.current = currentPresentation;
  }, [presentation, recoveryElapsedMs, syncState]);

  if (!presentation) return null;
  return <SyncStatusMessageBar variant={presentation.variant} label={presentation.label} />;
}
