import { useEffect, useState } from 'react';
import {
  bindOysterunAndroidForegroundRouteSync,
  refreshOysterunAndroidPushCapabilities,
  subscribeOysterunAndroidNativePushCapability,
  syncOysterunAndroidForegroundRoute,
} from './OysterunHostClient';
import {
  isOysterunCapacitorAndroidFCMRuntime,
  isOysterunCapacitorIOSRuntime,
} from './OysterunNotificationRuntime';

/**
 * P871-B fix-r2: Reactively tracks confirmed operational Android FCM capability.
 * Triggers `getCapabilities()` on mount when running inside Android App so mounted
 * consumers (Web audio, banners, watched-Mail/Session, favicon) never suppress Web
 * delivery while Firebase/Play Integrity is unconfigured, and update reactively once
 * operational FCM capability is confirmed.
 */
export function useOysterunCapacitorAndroidFCMRuntime(): boolean {
  const [androidFcmCapable, setAndroidFcmCapable] = useState<boolean>(() =>
    isOysterunCapacitorAndroidFCMRuntime()
  );

  useEffect(() => {
    setAndroidFcmCapable(isOysterunCapacitorAndroidFCMRuntime());
    const unsubscribe = subscribeOysterunAndroidNativePushCapability((capable) => {
      setAndroidFcmCapable(capable);
    });
    void refreshOysterunAndroidPushCapabilities().then(() => {
      setAndroidFcmCapable(isOysterunCapacitorAndroidFCMRuntime());
    });
    return unsubscribe;
  }, []);

  return androidFcmCapable;
}

export function useOysterunNativePushRuntime(): boolean {
  const androidFcmCapable = useOysterunCapacitorAndroidFCMRuntime();
  return isOysterunCapacitorIOSRuntime() || androidFcmCapable;
}

/**
 * P871-B fix-r2: Continuously syncs the current SPA route URL to Android's native
 * ForegroundState across React Router transitions, pushState/replaceState, and popstate.
 */
export function useOysterunAndroidForegroundRouteSync(routeKey: string): void {
  useEffect(() => bindOysterunAndroidForegroundRouteSync(), []);

  useEffect(() => {
    void syncOysterunAndroidForegroundRoute(
      typeof window !== 'undefined' ? window.location.href : routeKey
    );
  }, [routeKey]);
}
