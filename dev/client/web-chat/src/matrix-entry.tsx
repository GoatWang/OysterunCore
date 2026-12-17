/* eslint-disable import/first */
import { enableMapSet } from 'immer';
import '@fontsource/inter/variable.css';
import 'folds/dist/style.css';
import '../../session-data/session-action-menu-contract.css';
import { configClass, varsClass } from 'folds';

enableMapSet();

import './index.css';

import { trimTrailingSlash } from './app/utils/common';
import App from './app/pages/App';

// import i18n (needs to be bundled ;))
import './app/i18n';
import { unregisterLegacySiteWorker } from './oysterun/unregisterLegacySiteWorker';
import { pushSessionToSW } from './sw-session';
import { getFallbackSession } from './app/state/sessions';
import { recordOysterunRouteCNavigationDiagnostic } from './oysterun/OysterunHostClient';
import { installOysterunKeyboardCloseScrollReset } from './oysterun/OysterunKeyboardCloseScrollReset';
import { installOysterunAppCommandArrow } from './oysterun/OysterunAppCommandArrow';
import { installOysterunAndroidBackKey } from './oysterun/OysterunAndroidBackKey';
import { installOysterunAndroidSwipeTouchAction } from './oysterun/useOysterunCapacitorSwipeBack';
import { installSessionSetupProviderCheckDiagnostics } from './oysterun/OysterunSessionSetupDiagnostics';
import { installOysterunRenderWatchdog } from './oysterun/OysterunRenderWatchdog';
import { loadOysterunKnownHostOrigins } from './oysterun/OysterunHostOrigins';
import { installOysterunComposerRevealInApp } from './oysterun/OysterunComposerReveal';
import { installOysterunSafariPillReserve } from './oysterun/OysterunSafariPillReserve';

const ROUTEC_MATRIX_RECOVERY_EVENT = 'oysterun-routec-matrix-resume';
const ROUTEC_MATRIX_RECOVERY_SW_MESSAGE = 'oysterunRouteCMatrixResume';

document.body.classList.add(configClass, varsClass);
installOysterunKeyboardCloseScrollReset();
installOysterunAppCommandArrow();
installOysterunAndroidBackKey();
installOysterunComposerRevealInApp();
installOysterunSafariPillReserve();
installOysterunAndroidSwipeTouchAction();
installSessionSetupProviderCheckDiagnostics();
// P671: every screen's links (Terminal, file preview, Mail, chat) know all of
// this Host's addresses, also when that screen is the first page loaded.
void loadOysterunKnownHostOrigins();

// Register Service Worker
if ('serviceWorker' in navigator) {
  const webChatServiceWorkerScope = '/app/';
  const swUrl =
    import.meta.env.MODE === 'production'
      ? `${trimTrailingSlash(import.meta.env.BASE_URL)}/sw.js`
      : `/dev-sw.js?dev-sw`;

  const sendSessionToSW = () => {
    const session = getFallbackSession();
    pushSessionToSW(session?.baseUrl, session?.accessToken);
  };

  void unregisterLegacySiteWorker(navigator.serviceWorker, location.origin).catch(() => undefined);

  navigator.serviceWorker
    .register(swUrl, { scope: webChatServiceWorkerScope })
    .then(sendSessionToSW);
  navigator.serviceWorker.ready.then(sendSessionToSW);

    navigator.serviceWorker.addEventListener('message', (ev) => {
      const { type } = ev.data ?? {};

      if (type === 'requestSession') {
        sendSessionToSW();
        return;
      }

      if (type === ROUTEC_MATRIX_RECOVERY_SW_MESSAGE) {
        recordOysterunRouteCNavigationDiagnostic('notification_navigation', {
          navigation_source: 'web_chat_service_worker_notification_click',
          navigation_method: 'service_worker_client_navigate',
          target: typeof ev.data?.targetUrl === 'string' ? ev.data.targetUrl : '',
          same_url_before_navigation: ev.data?.sameUrl === true,
        });
        window.dispatchEvent(
          new CustomEvent(ROUTEC_MATRIX_RECOVERY_EVENT, {
            detail: {
              reason: 'service_worker_notification_resume',
              source: 'service_worker',
              targetUrl: typeof ev.data?.targetUrl === 'string' ? ev.data.targetUrl : null,
              sameUrl: ev.data?.sameUrl === true,
              dashboard_auth_cleared: false,
              raw_secret_material_exposed: false,
            },
          })
        );
      }
    });
  }

// P681 (Owner 2026-11-26): this is the app body. The sign-in entry (auth-entry.tsx) mounts the Host sign-in
// check and login page without waiting for it, starts loading this module at once, and renders the app body below
// the sign-in check when it arrives.
installOysterunRenderWatchdog();

export default App;
