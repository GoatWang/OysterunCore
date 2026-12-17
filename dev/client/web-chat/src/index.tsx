// Every /app/* path boots the same React tree (P681: sign-in entry first, app body loaded beside it). Host authentication and product
// routing are owned inside that tree instead of selecting a second document.
// P509: a main script that fails to load or start shows "could not load" with Reload (index.html).
import('./auth-entry').catch((error: Error) =>
  (window as unknown as { __oysterunPageLoad?: { fail: (reason: string) => void } }).__oysterunPageLoad?.fail(
    error?.name || 'load_error'
  )
);
