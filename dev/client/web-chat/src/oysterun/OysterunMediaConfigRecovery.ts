import { createContext, useContext } from 'react';
import type { MediaConfig } from '../app/hooks/useMediaConfig';

// P363: after the media (upload) configuration failed to load when the Chat was created, the "+" upload button must not
// stay disabled for good. Each trigger (tap on "+", back to the foreground, Host reachable again) asks this controller to
// read the configuration again. One read at a time; nothing more once a read succeeded.

export type OysterunMediaConfigRecovery = {
  /** Read the media configuration again unless it is loaded or a read is already running. */
  retry: (trigger: OysterunMediaConfigRetryTrigger) => void;
  /** The initial read finished (successfully or not); retries are allowed only after it. */
  settle: (loaded: boolean) => void;
  dispose: () => void;
};

export type OysterunMediaConfigRetryTrigger = 'upload_button' | 'foreground' | 'host_reachable';

export function createOysterunMediaConfigRecovery({
  read,
  onLoaded,
}: {
  read: () => Promise<Omit<MediaConfig, 'media_config_loaded'>>;
  onLoaded: (mediaConfig: MediaConfig) => void;
}): OysterunMediaConfigRecovery {
  let settled = false;
  let loaded = false;
  let reading = false;
  let disposed = false;
  return {
    settle: (initialLoaded) => {
      settled = true;
      loaded = initialLoaded;
    },
    retry: () => {
      if (!settled || loaded || reading || disposed) return;
      reading = true;
      read().then(
        (mediaConfig) => {
          reading = false;
          if (disposed) return;
          loaded = true;
          onLoaded({ ...mediaConfig, media_config_loaded: true });
        },
        () => {
          // Still unavailable: "+" stays disabled with the existing reason; the next trigger tries again.
          reading = false;
        }
      );
    },
    dispose: () => {
      disposed = true;
    },
  };
}

const MediaConfigRetryContext = createContext<
  ((trigger: OysterunMediaConfigRetryTrigger) => void) | undefined
>(undefined);

export const OysterunMediaConfigRetryProvider = MediaConfigRetryContext.Provider;

/** The retry of the enclosing ServerConfigsLoader (undefined outside one). */
export function useOysterunMediaConfigRetry() {
  return useContext(MediaConfigRetryContext);
}
