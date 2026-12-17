import { useLayoutEffect, useRef } from 'react';
import { recordManagedHostBrowserDiagnostic } from '../../../connectivity/managed-host-browser.mjs';

// P622: how long after entering a Session the composer's "+" upload button is drawn
// enabled. Measured at the commit that draws it, so a stalled render (P599) counts.
// One composer_upload_ready record per Session entry, to the Host diagnostics only.
export function useOysterunUploadReadyTiming(
  roomId: string,
  uploadEnabled: boolean,
  unavailableReason: string | undefined
): void {
  const entry = useRef<{ roomId: string; started: number; firstReason: string } | null>(null);
  useLayoutEffect(() => {
    entry.current = {
      roomId,
      started: performance.now(),
      firstReason: uploadEnabled ? 'none' : unavailableReason || 'unknown',
    };
    return () => {
      const { current } = entry;
      entry.current = null;
      // A Host with uploads turned off never becomes ready; only a pending media configuration counts.
      if (current?.roomId !== roomId || current.firstReason !== 'media_config_unavailable') return;
      recordManagedHostBrowserDiagnostic({
        event_type: 'composer_upload_ready',
        result: 'left_before_ready',
        reason: current.firstReason,
        duration_ms: Math.round(performance.now() - current.started),
      });
    };
    // A new entry starts only when the Session changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);
  useLayoutEffect(() => {
    const { current } = entry;
    if (!uploadEnabled || current?.roomId !== roomId) return;
    entry.current = null;
    recordManagedHostBrowserDiagnostic({
      event_type: 'composer_upload_ready',
      result: current.firstReason === 'none' ? 'ready_at_entry' : 'ready',
      reason: current.firstReason,
      duration_ms: Math.round(performance.now() - current.started),
      page_visibility_state: document.visibilityState,
    });
  }, [roomId, uploadEnabled]);
}
