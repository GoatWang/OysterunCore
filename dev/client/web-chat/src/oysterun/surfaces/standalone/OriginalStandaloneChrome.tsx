import { OysterunArrow } from '../../OysterunControls';
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { createHostConnectionFeedbackController } from '../../../../../connectivity/host-connection-feedback.mjs';
import { subscribeManagedHostConnectionStatus } from '../../../../../connectivity/managed-host-browser.mjs';
import { OysterunPageSidebarToggle } from '../../OysterunSessionSwitcher';
import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';

type BrowserControls = {
  loading: boolean;
  unavailable: boolean;
  index: number;
  length: number;
  shareTarget: string;
  previous(): void;
  next(): void;
  share(): void;
  // P674: only in the iPhone and Android App.
  openExternal?: () => void;
  leave(): void;
};
const paths = {
  previous: ['M15 18l-6-6 6-6'],
  next: ['M9 18l6-6-6-6'],
  share: [
    'M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07l-1.21 1.21',
    'M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07l1.21-1.21',
  ],
  close: ['M18 6 6 18', 'M6 6l12 12'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
};
const Icon = ({ kind }: { kind: keyof typeof paths }) => (
  <svg className="browser-titlebar-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {paths[kind].map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);
export function OriginalStandaloneChrome({
  screen,
  browser,
}: {
  screen: 'web' | 'browser';
  browser?: BrowserControls;
}) {
  const navigate = useNavigate();
  const [connection, setConnection] = useState<any>();
  useEffect(() => {
    if (typeof document.querySelector !== 'function') return;
    const feedback = createHostConnectionFeedbackController({ onPresentation: setConnection });
    const stop = subscribeManagedHostConnectionStatus((status: Record<string, unknown>) =>
      feedback.handleStatus(status)
    );
    return () => {
      stop();
      feedback.close();
    };
  }, []);
  const iconButton = (
    kind: keyof typeof paths,
    label: string,
    action: () => void,
    disabled = false
  ) => kind === 'previous' || kind === 'next' ? (
    <OysterunArrow forward={kind === 'next'} aria-label={label} title={label} disabled={disabled} onClick={action} data-oysterun-browser-real-topbar-action={kind} />
  ) : (
    <button
      className="icon-btn"
      aria-label={label}
      title={label}
      type="button"
      disabled={disabled}
      onClick={action}
      data-oysterun-browser-real-topbar-action={kind}
      data-oysterun-browser-share-target={kind === 'share' || kind === 'external' ? browser?.shareTarget : undefined}
      // P598: the browser's ← is its previous page; once there is none, back closes the browser.
      data-oysterun-back-action={kind === 'close' ? 'exit' : undefined}
    >
      <Icon kind={kind} />
    </button>
  );
  return (
    <>
      <header className="topbar">
        <div className="topbar-left">
          {browser ? (
            <>
              {iconButton(
                'previous',
                'Previous browser page',
                browser.previous,
                browser.loading || browser.unavailable || browser.index <= 0
              )}
              {iconButton(
                'next',
                'Next browser page',
                browser.next,
                browser.loading ||
                  browser.unavailable ||
                  browser.index < 0 ||
                  browser.index >= browser.length - 1
              )}
              <div className="topbar-title">
                <div className="page-title">
                  <strong>Browser</strong>
                </div>
              </div>
            </>
          ) : (
            <>
              {/* P421: Web is a first-level page. */}
              <OysterunPageSidebarToggle />
              <div className="topbar-title">
                <button
                  className="brand-link"
                  type="button"
                  onClick={() => navigate('/app/sessions')}
                >
                  {/* P526 (Owner): no subtitle; the title uses the Chat title style. */}
                  <strong data-oysterun-page-title="chat" style={OYSTERUN_CHAT_TITLE_STYLE}>Web</strong>
                </button>
              </div>
            </>
          )}
        </div>
        <div className="topbar-right">
          {browser && (
            <>
              {iconButton('share', 'Copy browser link', browser.share, !browser.shareTarget)}
              {browser.openExternal &&
                iconButton('external', 'Open in browser', browser.openExternal, !browser.shareTarget)}
              {iconButton('close', 'Close browser', browser.leave)}
            </>
          )}
        </div>
      </header>
      {connection?.visible && (
        <div className={`dashboard-connection-status ${connection.state}`} role="status">
          <span className="dashboard-connection-status-dot" aria-hidden="true" />
          <strong>{connection.label}</strong>
          <span id="dashboard-connection-status-qualifier">{connection.qualifier}</span>
        </div>
      )}
    </>
  );
}
