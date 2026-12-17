import { OysterunPageLoadingCard } from '../../OysterunPageLoadingCard';
import { hasOysterunInAppNavigation } from '../../OysterunInAppNavigation';
import { isOysterunNativeApp } from '../../device/OysterunDevice';
import { OysterunEntryNotices } from '../../OysterunEntryNotices';
import { OysterunWeeklyUpdatePrompt } from '../../OysterunProviderUpdates';
/* eslint-disable no-nested-ternary */
// P421 (Owner 2026-11-11 Q2 "A", Q3 "A"): the separate Sessions list page is
// gone; the sidebar is the Session list. /app/sessions (and /app, sign-in)
// opens the last Chat viewed here while it still runs, else the first running
// Session in sidebar order, else the "No sessions yet" screen, which also
// replaces the former "Session required" page.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { resolveEntryDestination } from '../../../../../session-data/entry-destination.mjs';
import { getSessionTagExpansionStateOwner } from '../../../../../session-data/session-tag-groups.mjs';
import {
  getOysterunHostSessionChatPathForSession,
  oysterunHostPageErrorText,
  refreshOysterunSessionMetadata,
  requestOysterunSessionSurface,
} from '../../OysterunHostClient';
import {
  expireOysterunHostSession,
  classifyOysterunHostRequestAuthRejection,
} from '../../OysterunHostAuthBoundary';
import {
  OYSTERUN_POST_STOP_STATE,
  readOysterunLastChat,
} from '../../OysterunEntryDestination';
import { consumeOysterunStaleSessionNotice } from '../../OysterunStaleSessionNotice';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { readOysterunLifecycleResult } from '../../OysterunLifecycleResult';
import { showOysterunLifecycleResultNotice } from '../../OysterunLifecycleResultNotice';
import { SharedHostFrame } from '../shared/SharedHostFrame';
import { resumeReasonShownInFull, resumeUnavailableReason } from '../../sessionRowActions';
import { isOysterunTrafficLimitError, OYSTERUN_TRAFFIC_LIMIT_TEXT, OYSTERUN_TRAFFIC_LIMIT_TITLE } from '../../oysterunTrafficLimit';

export { resumeReasonShownInFull, resumeUnavailableReason };

export const relativeTime = (value: string | null): string => {
  if (!value) return 'Not used yet';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    const hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const period = hours >= 12 ? 'PM' : 'AM';
    return `${period} ${hours % 12 || 12}:${minutes}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
};
export const folderName = (path: string | null): string =>
  path?.split('/').filter(Boolean).pop() || 'No folder';
export const runtimeLabel = (runtime: string | null): string =>
  runtime === 'codex'
    ? 'Codex'
    : runtime === 'xai'
    ? 'Grok'
    : runtime === 'agy'
    ? 'Antigravity'
    : runtime === 'opencode'
    ? 'OpenCode'
    : runtime === 'claude'
    ? 'Claude'
    : runtime || 'Provider';

// The former Sessions page frame and empty state (design D13, M7); its
// Search, Refresh and New Session are in the sidebar block.
function SessionsEntryFrame({ children }: { children: React.ReactNode }) {
  return (
    <SharedHostFrame title="Sessions" backPath="/app/sessions" root rootTopbarMode="sessions">
      <section
        id="entry-view"
        className="view view-page-scroll active"
        data-oysterun-sessions-frontend="react"
      >
        <div className="collection-layout sessions-collection-layout">
          <div className="collection-shell sessions-collection-shell">
            <section className="panel collection-panel sessions-collection-panel">
              <div className="collection-list sessions-collection-list" id="entry-agent-list">
                {children}
              </div>
            </section>
          </div>
        </div>
      </section>
    </SharedHostFrame>
  );
}

export function OysterunNoSessionScreen() {
  const navigate = useNavigate();
  return (
    <SessionsEntryFrame>
      <div className="empty-state sessions-empty-state" data-testid="oysterun-no-session-screen">
        <div className="sessions-empty-icon" aria-hidden="true" />
        <strong>No sessions yet</strong>
        <OysterunEntryNotices><OysterunWeeklyUpdatePrompt /></OysterunEntryNotices>
        <div className="empty-copy">Start from an existing project folder.</div>
        <div className="surface-action-row sessions-empty-actions">
          <button className="btn-primary" type="button" onClick={() => navigate('/app/session-setup')}>
            New Session
          </button>
          <button className="btn-secondary" type="button" onClick={() => navigate('/app/explorer')}>
            Open Explorer
          </button>
        </div>
      </div>
    </SessionsEntryFrame>
  );
}

export function SessionsSurface() {
  const navigate = useNavigate();
  const location = useLocation();
  const [state, setState] = useState<'resolving' | 'no_session'>('resolving');
  const startup = isOysterunNativeApp() && !hasOysterunInAppNavigation();
  const [showRetryNotice, setShowRetryNotice] = useState(false);
  // P781: the Relay refused the Sessions read because the Oysterun traffic is used up (retried every 15 s).
  const [trafficLimited, setTrafficLimited] = useState(false);
  const tagExpansionOwner = useMemo(
    () => getSessionTagExpansionStateOwner(window.localStorage, window.location.origin, window),
    []
  );
  const stoppedSessionId =
    (location.state as Record<string, unknown> | null)?.[OYSTERUN_POST_STOP_STATE] ?? '';
  // The stale-Session and legacy-link notices stay on screen (until ×) on the
  // page this entry opens.
  useEffect(() => {
    const notice = consumeOysterunStaleSessionNotice(location.pathname, location.search);
    if (notice) showOysterunShellNotice(notice, { persistent: true });
  }, [location.pathname, location.search]);
  // P450: after an update or Host restart, the result is shown until × (once
  // per result) on the page this entry opens, with a button to the Update block.
  useEffect(() => {
    void requestOysterunSessionSurface<{ lifecycle_result?: unknown }>('/admin/update-status', {
      method: 'GET',
    })
      .then((payload) =>
        showOysterunLifecycleResultNotice(readOysterunLifecycleResult(payload?.lifecycle_result), (href) =>
          navigate(href)
        )
      )
      .catch(() => {
        /* The result notice is optional; the entry does not depend on it. */
      });
  }, [navigate]);
  // A failed read shows the error notice and tries again on the former
  // Sessions page cadence (15 s).
  // P793: a refused read that finishes after this page left never shows a notice (it was queued and shown after the
  // next sign-in, on the Chat).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const resolve = useCallback((): Promise<boolean> => {
    const read = async (retryStaleSignIn: boolean): Promise<boolean> => {
      try {
        const view = await refreshOysterunSessionMetadata();
        const destination = resolveEntryDestination({
          rows: view.session_rows.filter((row) => row.session_id !== stoppedSessionId),
          lastChatSessionId: readOysterunLastChat(),
          tagExpansionState: tagExpansionOwner.getState(),
        });
        if (destination.kind === 'session') {
          navigate(getOysterunHostSessionChatPathForSession(destination.sessionId), {
            replace: true,
            state: startup ? { oysterunStartupChat: true } : null,
          });
          return true;
        }
        setState('no_session');
        return true;
      } catch (reason) {
        // A rejected dashboard sign-in signs out (P481: once the Host confirms it).
        const authOutcome = await classifyOysterunHostRequestAuthRejection(reason);
        if (authOutcome === 'signed_out') {
          expireOysterunHostSession();
          return true;
        }
        if (!mountedRef.current) return true;
        // P793: refused for an earlier sign-in while the current one is valid: ask once more, never show the refusal.
        if (authOutcome === 'stale_sign_in') return retryStaleSignIn ? read(false) : false;
        setShowRetryNotice(true);
        setTrafficLimited(isOysterunTrafficLimitError(reason));
        const message = oysterunHostPageErrorText(reason);
        showOysterunShellNotice(message, {
          error: true,
          dedupeKey: `sessions-entry:${message}`,
          suppressAfterDismiss: true,
        });
        return false;
      }
    };
    return read(true);
  }, [navigate, startup, stoppedSessionId, tagExpansionOwner]);
  useEffect(() => {
    let active = true;
    let timer = 0;
    setState('resolving');
    const attempt = () => {
      resolve()
        .then((done) => {
          if (active && !done) timer = window.setTimeout(attempt, 15_000);
        })
        .catch(() => undefined);
    };
    attempt();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [location.key, resolve]);

  if (state === 'no_session') return <OysterunNoSessionScreen />;
  if (startup && !showRetryNotice) return <OysterunPageLoadingCard watchPageLoad />;
  return (
    <SessionsEntryFrame>
      {trafficLimited ? (
        <div className="empty-state" role="alert" data-oysterun-sessions-traffic-limit="oysterun">
          <strong>{OYSTERUN_TRAFFIC_LIMIT_TITLE}</strong> {OYSTERUN_TRAFFIC_LIMIT_TEXT}
        </div>
      ) : (
        <div className="empty-state">Loading sessions...</div>
      )}
    </SessionsEntryFrame>
  );
}
