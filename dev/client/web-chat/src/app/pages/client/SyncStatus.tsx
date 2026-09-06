import { MatrixClient, SyncState } from 'matrix-js-sdk';
import React, { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Box, config, Line, Text } from 'folds';
import { useSyncState } from '../../hooks/useSyncState';
import { ContainerColor } from '../../styles/ContainerColor.css';

export const SYNC_RECONNECT_WARNING_DELAY_MS = 1_500;
export const SYNC_CONNECTION_LOST_DELAY_MS = 30_000;

type StateData = {
  current: SyncState | null;
  previous: SyncState | null | undefined;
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
  const [stateData, setStateData] = useState<StateData>({
    current: null,
    previous: undefined,
  });
  const [recoveryStartedAt, setRecoveryStartedAt] = useState<number | null>(null);
  const [presentationClock, setPresentationClock] = useState(() => Date.now());
  const priorPresentationRef = useRef<SyncStatusPresentation['variant'] | null>(null);

  useSyncState(
    mx,
    useCallback((current, previous) => {
      setStateData((s) => {
        if (s.current === current && s.previous === previous) {
          return s;
        }
        return { current, previous };
      });
    }, [])
  );

  useEffect(() => {
    if (!isSyncRecovering(stateData.current)) {
      setRecoveryStartedAt(null);
      setPresentationClock(Date.now());
      return;
    }
    setRecoveryStartedAt((current) => current ?? Date.now());
  }, [stateData.current]);

  useEffect(() => {
    recordManagedMatrixSyncDiagnostic({
      event_type: 'matrix_sync_state_changed',
      sync_state: stateData.current ?? 'null',
      previous_sync_state: stateData.previous ?? 'null',
    });
  }, [stateData.current, stateData.previous]);

  useEffect(() => {
    if (recoveryStartedAt === null) return undefined;
    const updateClock = () => setPresentationClock(Date.now());
    updateClock();
    const elapsedMs = Math.max(0, Date.now() - recoveryStartedAt);
    const timers = [
      SYNC_RECONNECT_WARNING_DELAY_MS - elapsedMs,
      SYNC_CONNECTION_LOST_DELAY_MS - elapsedMs,
    ]
      .filter((delayMs) => delayMs > 0)
      .map((delayMs) => window.setTimeout(updateClock, delayMs));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [recoveryStartedAt]);

  const recoveryElapsedMs =
    recoveryStartedAt === null ? 0 : Math.max(0, presentationClock - recoveryStartedAt);
  const presentation = getSyncStatusPresentation(stateData.current, recoveryElapsedMs);

  useEffect(() => {
    const currentPresentation = presentation?.variant ?? null;
    if (currentPresentation === priorPresentationRef.current) return;
    if (currentPresentation) {
      recordManagedMatrixSyncDiagnostic({
        event_type: 'matrix_sync_presentation_started',
        sync_state: stateData.current ?? 'null',
        presentation_kind: currentPresentation.toLowerCase(),
        recovery_duration_ms: recoveryElapsedMs,
      });
    } else if (priorPresentationRef.current) {
      recordManagedMatrixSyncDiagnostic({
        event_type: 'matrix_sync_presentation_cleared',
        sync_state: stateData.current ?? 'null',
        presentation_kind: priorPresentationRef.current.toLowerCase(),
        recovery_duration_ms: recoveryElapsedMs,
      });
    }
    priorPresentationRef.current = currentPresentation;
  }, [presentation, recoveryElapsedMs, stateData.current]);

  if (!presentation) return null;
  return <SyncStatusMessageBar variant={presentation.variant} label={presentation.label} />;
}
