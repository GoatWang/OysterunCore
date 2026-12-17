import { useEffect, useRef } from 'react';
import { subscribeOysterunAppForeground } from './device/OysterunAppForeground';
import { subscribeOysterunHostSettingsChange } from './OysterunHostClient';
import { oysterunHostSettingsChangeApplies, type OysterunHostSettingsScope } from './OysterunSettingsSync';

/**
 * P506 G7 (docs/_CLIENT_STATE_SYNC.md): a settings page reads its data again when
 * the App or tab returns to the foreground, when the connection to the Host is
 * restored, and when the Host announces a change to its settings made anywhere
 * (another tab or device, the CLI, an Agent). Opening the page reads it as before.
 */
export function useOysterunSettingsResync(
  scope: OysterunHostSettingsScope,
  reload: () => void,
  sessionId?: string | null
): void {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    const run = () => reloadRef.current();
    const stopForeground = subscribeOysterunAppForeground(run);
    const stopSettings = subscribeOysterunHostSettingsChange((change) => {
      if (oysterunHostSettingsChangeApplies(change, scope, sessionId)) run();
    });
    return () => {
      stopForeground();
      stopSettings();
    };
  }, [scope, sessionId]);
}
