import { useOysterunConfirmation } from '../../useOysterunConfirmation';
import { OysterunArrow, OysterunMoreButton } from '../../OysterunControls';
import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  isOysterunHostSignedOut,
  requestOysterunSessionSurface,
  getOysterunHostBrowserPath,
  getOysterunSessionDataSnapshot,
  refreshOysterunSessionMetadata,
  subscribeOysterunSessionData,
  type OysterunAgentCatalogResponse,
  type OysterunSessionDataView,
} from '../../OysterunHostClient';
// P598 item 9 (Owner Q2 A): the App opens Host websites and Host pages in the App on iOS and Android.
import { isOysterunDesktopBrowser, isOysterunNativeApp } from '../../device/OysterunDevice';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { classifyOysterunHostRequestAuthRejection } from '../../OysterunHostAuthBoundary';
import { openWebsiteBrowser, websiteBrowserDestination } from '../standalone/openWebsiteBrowser';
import { createHostConnectionFeedbackController } from '../../../../../connectivity/host-connection-feedback.mjs';
import { subscribeManagedHostConnectionStatus } from '../../../../../connectivity/managed-host-browser.mjs';
import { subscribeMailChanges } from './MailNotificationAdapter';
import { createOriginalMailConsumer, ORIGINAL_MAIL_MARKUP } from './OriginalMailConsumer';
import { OysterunPageSidebarToggle } from '../../OysterunSessionSwitcher';
import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';
import { resolveMailAvatar, scheduleProvider } from './mailAvatar';
import { cachedOysterunStoppedSessions, readOysterunStoppedSessions } from '../../OysterunStoppedSessions';

type MailSelectionState = {
  active: boolean;
  count: number;
  total: number;
  busy: boolean;
  allArchived: boolean;
};
const NO_SELECTION: MailSelectionState = { active: false, count: 0, total: 0, busy: false, allArchived: false };

type MailActionIconName = 'read' | 'unread' | 'archive' | 'trash' | 'select';
function MailActionIcon({ name }: { name: MailActionIconName }) {
  const paths = {
    read: ['M4 10.5 12 5l8 5.5V19H4z', 'm4 10.5 8 5.5 8-5.5'],
    unread: ['M4 6.5h16v12H4z', 'm4.5 7.5 7.5 6 7.5-6'],
    archive: ['M4 5h16v4H4z', 'M5.5 9v10h13V9', 'M10 13h4'],
    trash: ['M5 7h14', 'M9 7V5h6v2', 'm7 7 1 12h8l1-12', 'M10.5 11v5M13.5 11v5'],
    select: ['M5 5h14v14H5z', 'm8.5 12 2.5 2.5 4.5-5'],
  }[name];
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="18" height="18" fill="none"
      stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      {paths.map((d) => <path d={d} key={d} />)}
    </svg>
  );
}

export type MailRuntime = {
  subscribeMailChanges?(listener: () => void): () => void;
  request<T>(path: string, init?: RequestInit): Promise<T>;
  copy(value: string): Promise<void>;
  notice(message: string, error?: boolean, durationMs?: number): void;
  internalBrowser(): boolean;
  openRichLink(href: string, mailId: string, newTab?: boolean): Promise<void>;
  // A site link inside an HTML Mail: where the anchor itself must go.
  siteLink?(target: string, mailId: string): { href: string };
};
// P793: a Mail request refused for an earlier sign-in while the current one is valid (another tab signed in again) is
// sent once more. While this tab is signed out (another tab signed out), the requests still in flight fail; their
// errors are not shown (they were queued and shown on Mail after signing in again).
const requestMail = <T,>(path: string, init?: RequestInit): Promise<T> =>
  requestOysterunSessionSurface<T>(path, init).catch(async (reason: unknown) => {
    if ((await classifyOysterunHostRequestAuthRejection(reason)) === 'stale_sign_in') {
      return requestOysterunSessionSurface<T>(path, init);
    }
    throw reason;
  });
const transport = {
  subscribeMailChanges,
  request: requestMail,
  copy: (value: string) => navigator.clipboard.writeText(value),
  notice: (message: string, error = false, durationMs?: number) => {
    if (error && isOysterunHostSignedOut()) return;
    showOysterunShellNotice(message, { error, durationMs });
  },
  internalBrowser: isOysterunNativeApp,
};
export function MailSurface({ runtime }: { runtime?: MailRuntime }) {
  const [selection, setSelection] = useState<MailSelectionState>(NO_SELECTION);
  const sessionProviders = useRef(new Map<string, string | null>());
  const scheduleProviders = useRef(new Map<string, string>());
  const [connection, setConnection] = useState<{
    visible: boolean;
    state: string;
    label: string;
    qualifier: string;
  }>();
  const root = useRef<HTMLDivElement>(null);
  const consumer = useRef<ReturnType<typeof createOriginalMailConsumer>>();
  const { ask, dialog } = useOysterunConfirmation();
  const navigate = useNavigate();
  const location = useLocation();
  const { mailId = '' } = useParams();
  useEffect(() => {
    const feedback = createHostConnectionFeedbackController({ onPresentation: setConnection });
    const unsubscribe = subscribeManagedHostConnectionStatus((status: Record<string, unknown>) =>
      feedback.handleStatus(status)
    );
    return () => {
      unsubscribe();
      feedback.close();
    };
  }, []);
  // P587: provider logos for the Mail avatars — Session providers from the Session data the Chat sidebar uses: the
  // running Sessions and the stopped ones (its Stopped group, /sessions/history), so a stopped Session's mail keeps
  // its logo. Scheduler providers come from the Scheduler list.
  useEffect(() => {
    if (runtime) return undefined;
    let active = true;
    let runningProviders = new Map<string, string | null>();
    let stoppedProviders = new Map<string, string | null>(
      cachedOysterunStoppedSessions().map((row) => [row.session_id, row.runtime])
    );
    let runningIdsKey: string | null = null;
    const merge = () => {
      sessionProviders.current = new Map([...stoppedProviders, ...runningProviders]);
      consumer.current?.refreshAvatars();
    };
    // Read again whenever a Session starts or stops, as the sidebar does.
    const readStopped = () => {
      readOysterunStoppedSessions()
        .then((rows) => {
          if (!active) return;
          stoppedProviders = new Map(rows.map((row) => [row.session_id, row.runtime]));
          merge();
        })
        // Without the stopped list, a stopped Session's mail keeps the Oysterun icon; the sidebar reports the failure.
        .catch(() => undefined);
    };
    const apply = (view: OysterunSessionDataView) => {
      runningProviders = new Map(view.session_rows.map((row) => [row.session_id, row.runtime]));
      const key = view.session_rows.map((row) => row.session_id).sort().join(',');
      if (key !== runningIdsKey) {
        runningIdsKey = key;
        readStopped();
      }
      merge();
    };
    const snapshot = getOysterunSessionDataSnapshot();
    apply(snapshot);
    const unsubscribe = subscribeOysterunSessionData(apply);
    // Without Session data every avatar keeps the Oysterun icon; the sidebar reports that load failure.
    if (snapshot.core_status !== 'ready') refreshOysterunSessionMetadata().catch(() => undefined);
    transport
      .request<{ schedules?: Array<Record<string, unknown>> }>('/scheduler/schedules')
      .then(({ schedules = [] }) => {
        if (!active) return;
        scheduleProviders.current = new Map(
          schedules.map((row) => [String(row.id ?? ''), scheduleProvider(row)])
        );
        consumer.current?.refreshAvatars();
      })
      // Without the Scheduler list, Scheduler mail falls back to its run Session's provider or the Oysterun icon.
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [runtime]);
  useEffect(() => {
    if (!root.current) return undefined;
    // Phone browsers use the access mode to choose the tab's destination before the click.
    const siteAccess = new Map<string, string | undefined>();
    if (!runtime && !isOysterunDesktopBrowser()) {
      transport
        .request<OysterunAgentCatalogResponse>('/agents/catalog')
        .then(({ agents = [], websites = [] }) => {
          for (const entry of [...agents, ...websites]) {
            siteAccess.set(entry.agent_id, entry.website?.access ?? undefined);
          }
          consumer.current?.refreshSiteLinks();
        })
        .catch(() => undefined);
    }
    const siteBrowserPath = (target: string, returnPath: string) =>
      getOysterunHostBrowserPath(target, { source: 'mail', returnPath }) || returnPath;
    const siteAccessOf = (target: string) =>
      siteAccess.get(decodeURIComponent(new URL(target, window.location.origin).pathname.split('/')[2]));
    const defaultRuntime: MailRuntime = {
      ...transport,
      siteLink(target, id) {
        const browserPath = siteBrowserPath(target, `/app/mail/${encodeURIComponent(id)}`);
        return { href: websiteBrowserDestination(target, browserPath, siteAccessOf(target), isOysterunDesktopBrowser()) };
      },
      // P613: on desktop a plain click stays in this page, as in the iPhone App.
      async openRichLink(href, id, newTab = false) {
        const url = new URL(href, window.location.origin);
        const returnPath = `/app/mail/${encodeURIComponent(id)}`;
        if (url.pathname.startsWith('/sites/')) {
          const target = url.pathname + url.search + url.hash;
          openWebsiteBrowser({
            event: { preventDefault() {} },
            entryPath: target,
            browserPath: siteBrowserPath(target, returnPath),
            access: siteAccessOf(target),
            directSite: isOysterunDesktopBrowser(),
            internal: isOysterunNativeApp(),
            origin: window.location.origin,
            navigate,
            openPopup: (...args) => window.open(...args),
          });
        } else {
          if (url.pathname === '/app/unsupported-local-path') {
            transport.notice('This local path is not available in Explorer.', true);
            return;
          }
          url.searchParams.delete('source');
          url.searchParams.set('return_path', returnPath);
          if (url.pathname === '/app/file-preview' && !url.searchParams.get('mode'))
            url.searchParams.set('mode', 'rendered');
          const path = url.pathname + url.search;
          if (isOysterunNativeApp() || !newTab) navigate(path);
          else
            window.open(
              new URL(path, window.location.origin).toString(),
              '_blank',
              'noopener,noreferrer'
            );
        }
      },
    };
    consumer.current = createOriginalMailConsumer(root.current, {
      ...(runtime || defaultRuntime),
      navigate: (path: string, replace: boolean) => navigate(path, { replace }),
      avatarFor: (item: { session_id?: unknown; schedule_id?: unknown }) =>
        resolveMailAvatar(item, sessionProviders.current, scheduleProviders.current),
      ask,
      onSelectionChange: setSelection,
    });
    const stopFeed = (runtime || defaultRuntime).subscribeMailChanges?.(() =>
      consumer.current?.refreshAfterNotification()
    );
    return () => {
      stopFeed?.();
      consumer.current?.dispose();
      consumer.current = undefined;
      setSelection(NO_SELECTION);
    };
  }, [runtime, navigate]);
  useEffect(() => {
    const requested = (new URLSearchParams(location.search).get('filter') || '')
      .trim()
      .toLowerCase();
    const filter = ['inbox', 'unread', 'archived', 'all'].includes(requested) ? requested : 'inbox';
    const path = mailId
      ? `/app/mail/${encodeURIComponent(mailId)}`
      : `/app/mail${filter === 'inbox' ? '' : `?filter=${filter}`}`;
    if (location.pathname + location.search !== path) {
      navigate(path, { replace: true });
      return;
    }
    void consumer.current?.enter({ mailId, filter });
  }, [mailId, location.key, location.pathname, location.search, runtime, navigate]);
  const selecting = selection.active && !mailId;
  return (
    <main className="p273-mail" data-oysterun-mail-frontend="standalone-react" ref={root}>
      {dialog}
      {selecting && (
        // P587: Select mode at every width — Cancel, the count and Select all replace the title bar.
        <header className="topbar mail-select-topbar" data-oysterun-mail-select-bar="true">
          <button
            className="mail-select-text-button"
            type="button"
            disabled={selection.busy}
            onClick={() => consumer.current?.cancelSelection()}
          >
            Cancel
          </button>
          <strong className="mail-select-count" aria-live="polite">
            {selection.count} selected
          </strong>
          <button
            className="mail-select-text-button"
            type="button"
            disabled={selection.busy || selection.total === 0}
            onClick={() => consumer.current?.selectAll()}
          >
            Select all
          </button>
        </header>
      )}
      <header className={`topbar ${mailId ? 'mail-detail-mode' : ''}`} hidden={selecting}>
        <div className="topbar-left">
          {/* P421: the Mail list is a first-level page; a single Mail keeps ←. */}
          {!mailId && <OysterunPageSidebarToggle />}
          {mailId && (
            <OysterunArrow
              id="topbar-back-btn"
              className="icon-btn"
              aria-label="Go back"
              onClick={() => navigate(consumer.current?.backPath() || '/app/mail')} />
          )}
          <div className="topbar-title">
            {mailId ? (
              <div className="page-title">
                <strong style={OYSTERUN_CHAT_TITLE_STYLE}>Email</strong>
              </div>
            ) : (
              <button
                className="brand-link"
                type="button"
                onClick={() => navigate('/app/sessions')}
              >
                {/* P526 (Owner): no subtitle; the title uses the Chat title style. */}
                <strong data-oysterun-page-title="chat" style={OYSTERUN_CHAT_TITLE_STYLE}>Mail</strong>
              </button>
            )}
          </div>
        </div>
        <div className="topbar-right">
          {!mailId && (
            <button
              className="mail-select-start"
              type="button"
              onClick={() => consumer.current?.startSelection()}
            >
              <MailActionIcon name="select" />
              Select
            </button>
          )}
          <OysterunMoreButton
            className="mail-row-menu-button topbar-mail-actions hidden"
            id="topbar-mail-actions-btn"
            aria-label="Mail actions"
            data-mail-menu-action="open"
          />
        </div>
      </header>
      {connection?.visible && (
        <div className={`dashboard-connection-status ${connection.state}`} role="status">
          <span className="dashboard-connection-status-dot" aria-hidden="true" />
          <strong>{connection.label}</strong>
          <span id="dashboard-connection-status-qualifier">{connection.qualifier}</span>
        </div>
      )}
      <div className="mail-workspace" dangerouslySetInnerHTML={{ __html: ORIGINAL_MAIL_MARKUP }} />
      {selecting && (
        <div className="mail-select-actions" role="toolbar" aria-label="Selected mail actions">
          {(
            [
              ['read', 'Mark read', 'Read', 'read'],
              ['unread', 'Mark unread', 'Unread', 'unread'],
              selection.allArchived
                ? ['unarchive', 'Unarchive', 'Unarchive', 'archive']
                : ['archive', 'Archive', 'Archive', 'archive'],
              ['delete', 'Delete', 'Delete', 'trash'],
            ] as Array<readonly [string, string, string, MailActionIconName]>
          ).map(([action, label, shortLabel, icon]) => (
            <button
              aria-label={label}
              className={`mail-select-action${action === 'delete' ? ' danger' : ''}`}
              data-mail-bulk-action={action}
              disabled={selection.busy || selection.count === 0}
              key={action}
              onClick={() => {
                void consumer.current?.bulkAction(action);
              }}
              type="button"
            >
              <MailActionIcon name={icon} />
              <span className="mail-select-label-long">{label}</span>
              <span className="mail-select-label-short" aria-hidden="true">{shortLabel}</span>
            </button>
          ))}
        </div>
      )}
    </main>
  );
}
