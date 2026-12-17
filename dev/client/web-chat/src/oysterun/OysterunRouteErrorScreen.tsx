import React from 'react';
import { isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { isChunkLoadError } from './lazyWithChunkReload';

type PageLoadWindow = {
  __oysterunPageLoad?: { reload: () => void; logOutAndOpenLogin: () => void };
  Capacitor?: { isNativePlatform?: () => boolean };
};

// P619: a lazily loaded page whose file still fails after the one reload shows the
// page's existing "could not load" screen (index.html, P509/P514) with its Reload and,
// in the App, "Log out and open login". Every other error keeps React Router's default
// screen and its original error text (Owner 2026-11-20).
export function OysterunRouteErrorView({ error }: { error: unknown }) {
  if (isChunkLoadError(error)) {
    const page = window as unknown as PageLoadWindow;
    const inApp = page.Capacitor?.isNativePlatform?.() === true;
    return (
      <div
        className="oysterun-web-chat-loading-shell"
        role="status"
        aria-busy="false"
        data-oysterun-loading-stage="failed"
        data-oysterun-loading-failure="chunk_load_error"
        data-oysterun-loading-recovery-visible="true"
      >
        <div className="oysterun-web-chat-loading-card">
          <div className="oysterun-web-chat-loading-mark" aria-hidden="true" />
          <div className="oysterun-web-chat-loading-eyebrow">Oysterun</div>
          <h1 className="oysterun-web-chat-loading-title">Oysterun could not load</h1>
          <p className="oysterun-web-chat-loading-copy">
            Check your connection, then reload the page.
          </p>
          <button
            type="button"
            className="oysterun-web-chat-loading-reload"
            data-oysterun-loading-reload="true"
            onClick={() =>
              page.__oysterunPageLoad ? page.__oysterunPageLoad.reload() : window.location.reload()
            }
          >
            Reload
          </button>
          {inApp && page.__oysterunPageLoad ? (
            <button
              type="button"
              className="oysterun-web-chat-loading-reload oysterun-web-chat-loading-logout"
              data-oysterun-loading-logout="true"
              onClick={() => page.__oysterunPageLoad?.logOutAndOpenLogin()}
            >
              Log out and open login
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  let message: string;
  if (isRouteErrorResponse(error)) message = `${error.status} ${error.statusText}`;
  else if (error instanceof Error) message = error.message;
  else message = JSON.stringify(error);
  const stack = error instanceof Error ? error.stack : null;
  return (
    <>
      <h2>Unexpected Application Error!</h2>
      <h3 style={{ fontStyle: 'italic' }}>{message}</h3>
      {stack ? (
        <pre style={{ padding: '0.5rem', backgroundColor: 'rgba(200,200,200, 0.5)' }}>{stack}</pre>
      ) : null}
    </>
  );
}

export function OysterunRouteErrorScreen() {
  return <OysterunRouteErrorView error={useRouteError()} />;
}
