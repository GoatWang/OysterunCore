import React, { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { App } from '@capacitor/app';
import {
  Capabilities,
  ClientEvent,
  SyncState,
  validateAuthMetadata,
  ValidatedAuthMetadata,
} from 'matrix-js-sdk';
import { subscribeManagedHostConnectionStatus } from '../../../../connectivity/managed-host-browser.mjs';
import { AsyncStatus, useAsyncCallbackValue } from '../hooks/useAsyncCallback';
import { useMatrixClient } from '../hooks/useMatrixClient';
import { observeMediaPolicy, readMediaPolicy } from '../hooks/readMediaPolicy';
import { MediaConfig } from '../hooks/useMediaConfig';
import { promiseFulfilledResult } from '../utils/common';
import {
  createOysterunMediaConfigRecovery,
  OysterunMediaConfigRetryProvider,
} from '../../oysterun/OysterunMediaConfigRecovery';

export type ServerConfigs = {
  capabilities?: Capabilities;
  mediaConfig?: MediaConfig;
  authMetadata?: ValidatedAuthMetadata;
};

// P639: each Session has its own Matrix client, so every Session switch mounts a new loader that reads the media
// configuration again; "+" and drag-and-drop were refused until that read answered, and for good when it failed.
// All Sessions of one Host share one media configuration: the last one loaded for this Host is used meanwhile.
const lastLoadedMediaConfigByHost = new Map<string, MediaConfig>();

type ServerConfigsLoaderProps = {
  children: (configs: ServerConfigs) => ReactNode;
};
export function ServerConfigsLoader({ children }: ServerConfigsLoaderProps) {
  const mx = useMatrixClient();
  const fallbackConfigs = useMemo<ServerConfigs>(
    () => ({
      mediaConfig: {
        media_config_loaded: false,
        media_upload_enabled: false,
        media_upload_unavailable_reason:
          'File uploads are unavailable while media configuration is loading.',
      },
    }),
    []
  );

  const [configsState] = useAsyncCallbackValue<ServerConfigs, unknown>(
    useCallback(async () => {
      const result = await Promise.allSettled([
        mx.getCapabilities(),
        readMediaPolicy(mx),
        mx.getAuthMetadata(),
      ]);

      const capabilities = promiseFulfilledResult(result[0]);
      const mediaConfig = promiseFulfilledResult(result[1]);
      const authMetadata = promiseFulfilledResult(result[2]);
      let validatedAuthMetadata: ValidatedAuthMetadata | undefined;

      try {
        validatedAuthMetadata = validateAuthMetadata(authMetadata);
      } catch (e) {
        console.error(e);
      }

      return {
        capabilities,
        mediaConfig: mediaConfig
          ? {
              ...mediaConfig,
              media_config_loaded: true,
            }
          : {
              media_config_loaded: false,
              media_upload_enabled: false,
              media_upload_unavailable_reason:
                'File uploads are unavailable because media configuration could not be loaded.',
            },
        authMetadata: validatedAuthMetadata,
      };
    }, [mx])
  );

  // P363: a media configuration read again after the first read failed (capabilities and auth metadata keep the
  // first result).
  const [recoveredMediaConfig, setRecoveredMediaConfig] = useState<MediaConfig>();
  useEffect(() => observeMediaPolicy(mx, setRecoveredMediaConfig), [mx]);
  const recovery = useMemo(
    () =>
      createOysterunMediaConfigRecovery({
        read: () => readMediaPolicy(mx),
        onLoaded: setRecoveredMediaConfig,
      }),
    [mx]
  );
  useEffect(() => () => recovery.dispose(), [recovery]);

  const initialMediaConfigLoaded =
    configsState.status === AsyncStatus.Success
      ? configsState.data.mediaConfig?.media_config_loaded === true
      : undefined;
  const waitingForRecovery = initialMediaConfigLoaded === false && !recoveredMediaConfig;
  useEffect(() => {
    if (initialMediaConfigLoaded !== undefined) recovery.settle(initialMediaConfigLoaded);
  }, [initialMediaConfigLoaded, recovery]);

  // While "+" is disabled because the read failed: back to the foreground or the Host reachable again reads again.
  useEffect(() => {
    if (!waitingForRecovery) return undefined;
    const foreground = () => recovery.retry('foreground');
    const reachable = () => recovery.retry('host_reachable');
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') foreground();
    };
    const handlePageShow = (evt: PageTransitionEvent) => {
      if (evt.persisted) foreground();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', reachable);
    const app = App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) foreground();
    });
    let managedConnected: boolean | undefined;
    const unsubscribeManaged = subscribeManagedHostConnectionStatus(
      (status: { connection_state?: string } | null | undefined) => {
        const connected = status?.connection_state === 'connected';
        if (connected && managedConnected === false) reachable();
        managedConnected = connected;
      }
    );
    const handleSync = (state: SyncState, prevState: SyncState | null) => {
      const recovered =
        (state === SyncState.Syncing || state === SyncState.Prepared) &&
        (prevState === SyncState.Error || prevState === SyncState.Reconnecting);
      if (recovered) reachable();
    };
    mx.on(ClientEvent.Sync, handleSync);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', reachable);
      void app.then((handle) => handle.remove());
      unsubscribeManaged();
      mx.removeListener(ClientEvent.Sync, handleSync);
    };
  }, [waitingForRecovery, recovery, mx]);

  const loadedConfigs: ServerConfigs =
    configsState.status === AsyncStatus.Success ? configsState.data : fallbackConfigs;
  const readMediaConfig = recoveredMediaConfig ?? loadedConfigs.mediaConfig;
  const hostMediaConfig =
    readMediaConfig?.media_config_loaded === true
      ? readMediaConfig
      : lastLoadedMediaConfigByHost.get(mx.baseUrl);
  useEffect(() => {
    if (readMediaConfig?.media_config_loaded === true) {
      lastLoadedMediaConfigByHost.set(mx.baseUrl, readMediaConfig);
    }
  }, [mx, readMediaConfig]);
  const configs: ServerConfigs = hostMediaConfig
    ? { ...loadedConfigs, mediaConfig: hostMediaConfig }
    : loadedConfigs;

  return (
    <OysterunMediaConfigRetryProvider value={recovery.retry}>
      {children(configs)}
    </OysterunMediaConfigRetryProvider>
  );
}
