import { useEffect } from 'react';
import { setFavicon } from '../app/utils/dom';
import {
  getOysterunSessionDataSnapshot,
  refreshOysterunSessionDecoration,
  subscribeOysterunSessionData,
} from './OysterunHostClient';
import { useOysterunNativePushRuntime } from './useOysterunNativePushRuntime';
import { isOysterunTrafficLimitActive } from './oysterunTrafficLimit';
import {
  OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH,
  createOysterunUnreadFaviconController,
  renderCompletedUnreadFavicon,
} from '../../../session-data/completed-unread-favicon.mjs';
import {
  createWebFaviconCoordinator,
  webFaviconCoordinationAvailable,
} from '../../../notifications/web-favicon-coordination.mjs';

const refreshDecoration = () => {
  if (typeof isOysterunTrafficLimitActive === 'function' && isOysterunTrafficLimitActive()) return;
  void refreshOysterunSessionDecoration().catch(() => undefined);
};

/**
 * R1025-F14: the red favicon dot under the one rule shared by every Oysterun
 * page (completed-unread-favicon.mjs). The iOS App has no favicon.
 */
export function useOysterunUnreadFavicon(): void {
  const nativePushRuntime = useOysterunNativePushRuntime();
  useEffect(() => {
    if (nativePushRuntime) return undefined;
    if (!webFaviconCoordinationAvailable()) {
      console.warn('[oysterun-ui] Favicon dot off: this browser offers no IndexedDB');
      return undefined;
    }
    let active = true;
    let applyRevision = 0;
    let unreadIcons: { 16: string; 32: string } | undefined;
    const coordinator = createWebFaviconCoordinator();
    const controller = createOysterunUnreadFaviconController({
      coordinator,
      getSnapshot: getOysterunSessionDataSnapshot,
      subscribe: subscribeOysterunSessionData,
      refreshOnFocus: refreshDecoration,
      apply: (displayed: boolean) => {
        const revision = ++applyRevision;
        void (async () => {
          if (displayed) {
            unreadIcons ??= {
              16: await renderCompletedUnreadFavicon(16),
              32: await renderCompletedUnreadFavicon(32),
            };
            if (active && revision === applyRevision) setFavicon(unreadIcons);
          } else if (active && revision === applyRevision) {
            setFavicon(OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH);
          }
        })();
      },
    });
    controller.start();
    return () => {
      active = false;
      controller.stop();
      coordinator.close();
    };
  }, [nativePushRuntime]);
}

/**
 * The React-only Host pages (Mail, Web, Explorer and the other standalone
 * surfaces): the same dot, with their Session data refreshed like a Chat page
 * (every 5 s and when the page is shown).
 */
export function OysterunUnreadFavicon(): null {
  const nativePushRuntime = useOysterunNativePushRuntime();
  useOysterunUnreadFavicon();
  useEffect(() => {
    if (nativePushRuntime) return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshDecoration();
    };
    refreshDecoration();
    const timer = window.setInterval(refreshDecoration, 5000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [nativePushRuntime]);
  return null;
}
