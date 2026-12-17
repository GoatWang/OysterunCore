// P681: the one loading card. Same markup and classes as index.html's #oysterun-web-chat-pre-react-loading
// (styled in index.html), so React taking over the page changes nothing on screen.
import React, { ReactNode, useLayoutEffect } from 'react';

type PageLoadWatch = { reload?: () => void; logOutAndOpenLogin?: () => void; attach?: () => void };
const pageLoadWatch = () => (window as unknown as { __oysterunPageLoad?: PageLoadWatch }).__oysterunPageLoad;

export function OysterunPageLoadingCard({
  title = 'Opening Oysterun...',
  copy = 'Loading sessions...',
  children,
  authCheck = false,
  watchPageLoad = false,
}: {
  title?: string;
  copy?: string;
  children?: ReactNode;
  authCheck?: boolean;
  // P681 (verify R1, P509 unchanged): the app body's loading card takes over index.html's place for the P509
  // load watch: same id and buttons, so a body that fails or stalls shows "could not load" with Reload here.
  watchPageLoad?: boolean;
}) {
  useLayoutEffect(() => {
    if (watchPageLoad) pageLoadWatch()?.attach?.();
  }, [watchPageLoad]);
  return (
    <div
      id={watchPageLoad ? 'oysterun-web-chat-pre-react-loading' : undefined}
      data-oysterun-loading-stage={watchPageLoad ? 'document_shell' : undefined}
      data-oysterun-loading-recovery-visible={watchPageLoad ? 'false' : undefined}
      className="oysterun-web-chat-loading-shell"
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-oysterun-unified-loading-surface={authCheck ? 'host-auth-check' : 'app-body'}
      data-oysterun-host-auth-check={authCheck ? 'true' : undefined}
    >
      <div className="oysterun-web-chat-loading-card">
        <div className="oysterun-web-chat-loading-mark" aria-hidden="true" />
        <div className="oysterun-web-chat-loading-eyebrow">Oysterun</div>
        <h1 className="oysterun-web-chat-loading-title">{title}</h1>
        <p className="oysterun-web-chat-loading-copy">{copy}</p>
        {watchPageLoad ? (
          <>
            <button
              type="button"
              className="oysterun-web-chat-loading-reload"
              data-oysterun-loading-reload="true"
              onClick={() => (pageLoadWatch()?.reload ? pageLoadWatch()?.reload?.() : window.location.reload())}
              hidden
            >
              Reload
            </button>
            <button
              type="button"
              className="oysterun-web-chat-loading-reload oysterun-web-chat-loading-logout"
              data-oysterun-loading-logout="true"
              onClick={() => pageLoadWatch()?.logOutAndOpenLogin?.()}
              hidden
            >
              Log out and open login
            </button>
          </>
        ) : null}
        {children}
      </div>
    </div>
  );
}
