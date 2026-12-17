import { App } from '@capacitor/app';
import { useEffect, useState } from 'react';
import { readOysterunIntakeReceipts } from './OysterunHostClient';

// Live Cancel state expires. Delivery acknowledgements are monotonic and
// scoped to the visible window of the bound Session, including on foreground.
export function useOysterunIntakeReceipts(
  sessionId: string,
  roomId: string,
  eventIds: string[],
  relatedPollingAllowed: boolean,
) {
  const scope = JSON.stringify([sessionId, roomId]);
  const windowKey = JSON.stringify(eventIds);
  const [receipts, setReceipts] = useState<{scope: string; ids: Set<string>}>();

  useEffect(() => {
    const ids: string[] = JSON.parse(windowKey);
    if (!sessionId || ids.length === 0) return undefined;
    const controller = new AbortController();
    let inFlight = false;
    let refreshRequested = false;
    async function refresh() {
      if (inFlight) {
        refreshRequested = true;
        return;
      }
      inFlight = true;
      try {
        const confirmed = new Set<string>();
        for (let i = 0; i < ids.length; i += 80) {
          const batch = ids.slice(i, i + 80);
          const result = await readOysterunIntakeReceipts(sessionId, roomId, batch, controller.signal);
          if (controller.signal.aborted || result.session_id !== sessionId || result.room_id !== roomId) return;
          for (const id of result.received) if (batch.includes(id)) confirmed.add(id);
        }
        setReceipts(previous => {
          const merged = new Set(ids.filter(id => confirmed.has(id) ||
            (previous?.scope === scope && previous.ids.has(id))));
          return { scope, ids: merged };
        });
      } catch {
        // Keep exact positives on a failed read. A new window, turn or
        // connection/foreground transition reads the visible IDs again.
      } finally {
        inFlight = false;
        if (refreshRequested && !controller.signal.aborted) {
          refreshRequested = false;
          void refresh();
        }
      }
    }
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    void refresh();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    const app = App.addListener('appStateChange', ({ isActive }) => { if (isActive) visible(); });
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', visible);
      void app.then(listener => listener.remove());
    };
  }, [sessionId, roomId, scope, windowKey, relatedPollingAllowed]);
  return receipts?.scope === scope ? receipts.ids : undefined;
}
