import { OysterunEmptyState } from '../../OysterunControls';
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

// P598 item 9 (Owner Q2 A): the App opens Host websites and Host pages in the App on iOS and Android.
import { isOysterunDesktopBrowser, isOysterunNativeApp } from '../../device/OysterunDevice';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import {
  createOysterunHostBrowserHandoffLaunch,
  getOysterunHostBrowserPath,
  recordOysterunHostTelemetryFeature,
  requestOysterunSessionSurface,
  type OysterunAgentCatalogResponse,
  type OysterunAgentWebsiteCatalogEntry,
  type OysterunProjectRegistrationIssue,
} from '../../OysterunHostClient';
import * as css from './StandaloneSurface.css';
import {OriginalStandaloneChrome} from './OriginalStandaloneChrome';
import { openWebsiteBrowser } from './openWebsiteBrowser';

export type WebsiteRow = {
  agentId: string;
  displayName: string;
  active: boolean;
  available: boolean;
  availability: string;
  entryPath: string;
  root: string;
  access: string;
  reason: string;
};

export type WebsitePreferencesSnapshot = {
  managed_tunnel_quota?: { site?: { state?: string } | null } | null;
  account?: { bound?: boolean } | null;
  website_sharing_available?: boolean;
  self_hosted?: {
    self_hosted_enabled?: boolean;
    self_hosted_url?: string | null;
    self_hosted_sites_url?: string | null;
  } | null;
};

export type WebsiteSurfaceRuntime = {
  requestCatalog(): Promise<OysterunAgentCatalogResponse>;
  copyText(value: string): Promise<void>;
  createHandoff(target: string): Promise<{ launchUrl: string }>;
  isInternalBrowser(): boolean;
  openPopup(url: string, target: string, features?: string): Window | null;
  origin(): string;
  /** M6: single /dev/preferences read per mount shared across sitePaused & accountBound. */
  requestPreferences?(): Promise<WebsitePreferencesSnapshot>;
  /** P781 O2: legacy test override when requestPreferences is omitted. */
  requestSiteTrafficPaused?(): Promise<boolean>;
  /** P699-B Q10=A2: legacy test override when requestPreferences is omitted. */
  requestAccountBound?(): Promise<boolean>;
  /** P832: best-effort web feature telemetry on valid open-site handoff. */
  recordWebFeature?(): Promise<boolean | void>;
};

const defaultRuntime: WebsiteSurfaceRuntime = {
  requestCatalog: () =>
    requestOysterunSessionSurface('/agents/catalog?refresh_browser_root=1'),
  copyText: (value) => navigator.clipboard.writeText(value),
  createHandoff: createOysterunHostBrowserHandoffLaunch,
  isInternalBrowser: isOysterunNativeApp,
  openPopup: (url, target, features) => window.open(url, target, features),
  origin: () => window.location.origin,
  requestPreferences: () =>
    requestOysterunSessionSurface<WebsitePreferencesSnapshot>('/dev/preferences'),
  recordWebFeature: () => recordOysterunHostTelemetryFeature('web'),
};

// P781 O2 (wording of Host Preferences "Managed Relay Usage", P746).
export const WEBSITE_SITE_TRAFFIC_PAUSED_TEXT = 'Site traffic is used up: sites pause through the Relay until next UTC month.';

const sanitizeEntryPath = (value: string | null | undefined): string => {
  const path = value?.trim() ?? '';
  return path.startsWith('/sites/') ? path : '';
};

export const normalizeWebsiteCatalogEntry = (
  entry: OysterunAgentWebsiteCatalogEntry
): WebsiteRow => {
  const website = entry.website;
  const entryPath = sanitizeEntryPath(website?.canonical_entry_path || website?.entry_path);
  const availability =
    website?.availability?.trim() || (website?.available === true ? 'available' : 'unavailable');
  return {
    agentId: entry.agent_id?.trim() ?? '',
    displayName: entry.display_name?.trim() || entry.agent_id?.trim() || 'Agent website',
    active: entry.active === true,
    available: website?.available === true && Boolean(entryPath),
    availability,
    entryPath,
    root: website?.root?.trim() || 'No root configured',
    access: website?.access?.trim() || 'unknown',
    reason: website?.reason_message?.trim() || website?.reason?.trim() || '',
  };
};

export const formatProjectRegistrationIssues = (
  issues: OysterunProjectRegistrationIssue[] | undefined
): string =>
  (issues ?? [])
    .filter((issue) => issue.code === 'project_id_collision')
    .map((issue) => {
      const projectId = issue.project_id?.trim() || 'unknown';
      const folders = (issue.folders ?? []).map((folder) => folder.trim()).filter(Boolean);
      const folderText = folders.length
        ? `\n${folders.map((folder) => `- ${folder}`).join('\n')}`
        : '';
      return `Project registration conflict: multiple Browser Root folders resolve to ${projectId}.${folderText}\nRename one folder to create a unique project ID.`;
    })
    .join('\n\n');

const WebsiteAvatar = ({ available }: { available: boolean }) => (
  <span className={`${css.Avatar} ${available ? '' : css.AvatarUnavailable}`} aria-hidden="true">
    <svg viewBox="0 0 24 24" focusable="false">
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17Z" />
      <path d="M3.5 12h17" />
      <path d="M12 3.5c2 2.18 3 5.02 3 8.5s-1 6.32-3 8.5c-2-2.18-3-5.02-3-8.5s1-6.32 3-8.5Z" />
    </svg>
  </span>
);

const ActionIcon = ({ copy }: { copy?: boolean }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {copy ? (
      <>
        <path d="M8 7.5V5.8c0-1 .8-1.8 1.8-1.8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8h-1.7" />
        <path d="M5.8 8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8H5.8c-1 0-1.8-.8-1.8-1.8V9.8C4 8.8 4.8 8 5.8 8Z" />
      </>
    ) : (
      <>
        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
        <path d="M15 3h6v6" />
        <path d="M10 14L21 3" />
      </>
    )}
  </svg>
);

export function WebsiteSurface({ runtime = defaultRuntime }: { runtime?: WebsiteSurfaceRuntime }) {
  const navigate = useNavigate();
  const [catalog, setCatalog] = useState<OysterunAgentCatalogResponse>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [sitePaused, setSitePaused] = useState(false);
  const [accountBound, setAccountBound] = useState<boolean>(true);
  const [selfHostedSitesActive, setSelfHostedSitesActive] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    // Reset derived preferences state when runtime/Host/account changes so stale replies never stick.
    setSitePaused(false);
    setAccountBound(true);
    setSelfHostedSitesActive(false);
    // M6: share ONE /dev/preferences promise per active mount (no global cache); catalog stays independent.
    if (runtime.requestPreferences) {
      runtime
        .requestPreferences()
        .then((preferences) => {
          if (!active) return;
          const shSitesActive = Boolean(
            preferences?.self_hosted?.self_hosted_enabled &&
              preferences?.self_hosted?.self_hosted_sites_url
          );
          setSelfHostedSitesActive(shSitesActive);
          setSitePaused(preferences?.managed_tunnel_quota?.site?.state === 'site_suspended');
          setAccountBound(
            preferences?.website_sharing_available === true ||
              shSitesActive ||
              preferences?.account?.bound !== false
          );
        })
        .catch(() => undefined);
    } else {
      // Backwards compatibility for unit-test runtimes supplying separate overrides.
      runtime.requestSiteTrafficPaused?.().then((paused) => { if (active) setSitePaused(paused); }, () => undefined);
      runtime.requestAccountBound?.().then((bound) => { if (active) setAccountBound(bound); }, () => undefined);
    }
    runtime
      .requestCatalog()
      .then((response) => {
        if (!active) return;
        setCatalog(response);
        setError('');
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(oysterunTranslateUserError(cause, { isUpload: false, fallback: 'Could not load websites.' }));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [runtime]);

  const rows = useMemo(
    () =>
      (catalog?.websites ?? [])
        .map(normalizeWebsiteCatalogEntry)
        .filter((entry) => Boolean(entry.agentId) && Boolean(entry.entryPath)),
    [catalog]
  );
  const availableCount = rows.filter((entry) => entry.available).length;
  const registrationIssues = formatProjectRegistrationIssues(catalog?.project_registration_issues);
  const registrationIssueKey = registrationIssues
    ? `website-project-registration:${registrationIssues}`
    : '';
  const previousRegistrationIssueKey = React.useRef('');
  useEffect(() => {
    if (error) showOysterunShellNotice(error, { error: true });
  }, [error]);
  useEffect(() => {
    const previous = previousRegistrationIssueKey.current;
    if (previous && previous !== registrationIssueKey) resolveOysterunShellNotice(previous);
    previousRegistrationIssueKey.current = registrationIssueKey;
    if (registrationIssueKey) {
      showOysterunShellNotice(registrationIssues, {
        error: true,
        dedupeKey: registrationIssueKey,
        suppressAfterDismiss: true,
      });
    }
  }, [registrationIssueKey, registrationIssues]);

  const copyLink = async (entry: WebsiteRow) => {
    try {
      await runtime.copyText(new URL(entry.entryPath, runtime.origin()).toString());
      const message = `Copied link for ${entry.displayName}`;
      showOysterunShellNotice(message);
    } catch (cause) {
      const message = oysterunTranslateUserError(cause, { fallback: 'Could not copy link.' });
      showOysterunShellNotice(message, { error: true });
    }
  };

  const openWebsite = (event: React.MouseEvent, entry: WebsiteRow) => {
    const browserPath = getOysterunHostBrowserPath(entry.entryPath, {
      source: 'web',
      returnPath: '/app/web',
    });
    if (!browserPath) return;
    // Best-effort web feature telemetry on valid open-site handoff (isolated from UI & navigation).
    void Promise.resolve(runtime.recordWebFeature?.()).catch(() => undefined);
    openWebsiteBrowser({
      event,
      entryPath: entry.entryPath,
      browserPath,
      access: entry.access,
      directSite: isOysterunDesktopBrowser(),
      internal: runtime.isInternalBrowser(),
      origin: runtime.origin(),
      navigate,
      openPopup: runtime.openPopup,
    });
  };

  return (
    <main
      className={`${css.Root} p273-mail p273-standalone`}
      data-oysterun-host-web-route="/app/web"
      data-oysterun-host-web-source="/agents/catalog"
    >
      <OriginalStandaloneChrome screen="web" />
      <div className="standalone-workspace collection-workspace">
      <section className={css.Panel}>
        {/* P786: the list error and project ID conflicts are shown only as page-top notices (P449 A37, Q-B/C04). */}
        {!loading && !error && rows.length === 0 && (
          <OysterunEmptyState title="No configured websites">No /sites entries are available.</OysterunEmptyState>
        )}
        {rows.length > 0 && (
          <section className={css.List} data-oysterun-host-web-list="configured_agent_websites">
            <div className={css.SectionHeader}>
              WEBSITES{' '}
              <span>
                {availableCount} {sitePaused ? 'PAUSED' : 'AVAILABLE'} · {rows.length} TOTAL
              </span>
            </div>
            <div>
              {rows.map((entry) => {
                const paused = sitePaused && entry.available;
                const dualModeSelfHostedActive = paused && selfHostedSitesActive;
                const sharingRequiresAccount =
                  !accountBound &&
                  (entry.access === 'password' || entry.access === 'public');
                const statusPill: { label: string; tone: 'warning' | 'error' } | null = dualModeSelfHostedActive
                  ? { label: 'Tunnel paused · Self-hosted active', tone: 'warning' }
                  : paused
                  ? { label: 'Paused', tone: 'warning' }
                  : !entry.available
                  ? {
                      label: entry.availability === 'unconfigured' ? 'Unconfigured' : 'Unavailable',
                      tone: 'error',
                    }
                  : sharingRequiresAccount
                  ? { label: 'Limited', tone: 'warning' }
                  : null;
                const previewText = dualModeSelfHostedActive
                  ? 'Managed Tunnel site traffic is paused until next UTC month. Self-hosted Websites URL remains active.'
                  : paused
                  ? WEBSITE_SITE_TRAFFIC_PAUSED_TEXT
                  : entry.available
                  ? ''
                  : entry.reason || 'Website is unavailable.';
                return (
                  <article
                    className={css.Row}
                    data-agent-id={entry.agentId}
                    data-oysterun-host-web-row="true"
                    data-oysterun-host-web-row-state={entry.availability}
                    data-oysterun-host-web-row-available={String(entry.available)}
                    data-oysterun-host-web-row-site-traffic-paused={String(paused)}
                    data-oysterun-host-web-row-account-required={String(sharingRequiresAccount)}
                    data-oysterun-host-web-entry-path={entry.entryPath}
                    data-oysterun-host-web-root={entry.root}
                    data-oysterun-host-web-access={entry.access}
                    data-oysterun-host-web-unavailable-reason={entry.reason}
                    key={entry.agentId}
                  >
                    <div className={css.RowMain}>
                      <WebsiteAvatar available={entry.available} />
                      <span className={css.Copy}>
                        <span className={css.TitleLine}>
                          <strong title={entry.displayName}>{entry.displayName}</strong>
                          {statusPill ? (
                            <span
                              className={`${css.StatusPill} ${
                                statusPill.tone === 'error'
                                  ? css.StatusPillError
                                  : css.StatusPillWarning
                              }`}
                              data-oysterun-web-status-pill={statusPill.tone}
                            >
                              {statusPill.label}
                            </span>
                          ) : null}
                        </span>
                        {!paused && sharingRequiresAccount ? (
                          <span className={css.BindRow} data-oysterun-web-bind-row="true">
                            <button
                              className={css.StateBindLink}
                              data-web-action="bind-account"
                              data-oysterun-website-account-gate="website-surface"
                              onClick={() => navigate('/app/settings#host-preferences-account-section')}
                              type="button"
                            >
                              <ActionIcon />
                              <span>Bind to share</span>
                            </button>
                          </span>
                        ) : null}
                        {previewText ? <span className={css.Preview}>{previewText}</span> : null}
                        <span className={css.Details}>
                          <span>{entry.access}</span>
                          <span title={entry.entryPath}>{entry.entryPath || '/sites/'}</span>
                        </span>
                      </span>
                    </div>
                    <div className={css.RowActions}>
                      <button
                        aria-label={`Open ${entry.displayName}`}
                        className={css.ActionButton}
                        data-web-action="open"
                        data-oysterun-host-web-open-action="browser_launcher"
                        disabled={!entry.available}
                        onClick={(event) => openWebsite(event, entry)}
                        title="Open"
                        type="button"
                      >
                        <ActionIcon />
                      </button>
                      <button
                        aria-label={`Copy link for ${entry.displayName}`}
                        className={css.ActionButton}
                        data-web-action="copy"
                        data-oysterun-host-web-copy-link-target={entry.entryPath}
                        disabled={!entry.entryPath}
                        onClick={() => void copyLink(entry)}
                        title="Copy link"
                        type="button"
                      >
                        <ActionIcon copy />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}
      </section>
      </div>
    </main>
  );
}
