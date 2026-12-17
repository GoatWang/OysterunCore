// P681 (Owner 2026-11-26 "Why it take so long and change three version of the loading page before I can get into
// the login page?"): the Host sign-in check and the login page no longer wait for the whole app. This entry holds
// only them; the app body (matrix-entry.tsx) starts downloading at once (index.html also preloads it) and renders
// below the sign-in check when it arrives. Until then a signed-in page shows the same loading card as index.html.
import React, { Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { OysterunHostAuthBoundary } from './oysterun/OysterunHostAuthBoundary';
import { OysterunPageLoadingCard } from './oysterun/OysterunPageLoadingCard';
import { OysterunAppBodyLoadBoundary } from './oysterun/OysterunAppBodyLoadBoundary';

const appBody = import('./matrix-entry');
let appBodyLoadError: unknown = null;
// P509: a body that fails to load shows "could not load" with Reload (index.html).
appBody.catch((error: Error) => {
  appBodyLoadError = error;
  (window as unknown as { __oysterunPageLoad?: { fail: (reason: string) => void } }).__oysterunPageLoad?.fail(
    error?.name || 'load_error'
  );
});
// P681 (verify R1): the P509 watch keeps going after the sign-in entry replaced index.html's page (the app body's
// loading card below shows its message) and ends once the body has loaded.
appBody.then(
  () => (window as unknown as { __oysterunPageLoad?: { done?: () => void } }).__oysterunPageLoad?.done?.(),
  () => undefined
);
const AppBody = lazy(() => appBody);

const rootContainer = document.getElementById('root');
if (rootContainer === null) {
  console.error('Root container element not found!');
} else {
  createRoot(rootContainer).render(
    <OysterunHostAuthBoundary>
      <OysterunAppBodyLoadBoundary isLoadError={(error) => error !== null && error === appBodyLoadError}>
        <Suspense fallback={<OysterunPageLoadingCard watchPageLoad />}>
          <AppBody />
        </Suspense>
      </OysterunAppBodyLoadBoundary>
    </OysterunHostAuthBoundary>
  );
}
