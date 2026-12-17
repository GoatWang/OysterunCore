import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';
import { OysterunArrow } from '../../OysterunControls';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { ExplorerView } from '../../explorer';
import type {
  ExplorerCallbacks,
  ExplorerNavigationIntent,
  ExplorerRouteContext,
  ExplorerViewHandle,
} from '../../explorer';
import {
  getOysterunCurrentSessionFolder,
  getOysterunHostSessionChatPath,
  getOysterunHostSessionIdFromPathname,
  getOysterunRouteCPathMemory,
  rememberOysterunRouteCExplorerPath,
} from '../../OysterunHostClient';
import { SessionSurfaceStatus } from '../SessionSurfaceStatus';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { createExplorerHostAdapter } from './ExplorerHostAdapter';

import './ExplorerSurface.css';

type ExplorerTopbarProps = {
  path: string;
  createDisabled?: boolean;
  onCreate?: () => void;
  onReturn: () => void;
};

function ExplorerTopbar({ path, createDisabled = false, onCreate, onReturn }: ExplorerTopbarProps) {
  return (
    <header className="oysterun-explorer-topbar">
      <OysterunArrow type="button" aria-label="Return to Chat" onClick={onReturn} />
      <div>
        <strong style={OYSTERUN_CHAT_TITLE_STYLE}>Explorer</strong>
        <span>{path}</span>
      </div>
      <button
        type="button"
        aria-label="Create folder"
        data-testid="oysterun-explorer-add-folder"
        disabled={createDisabled}
        onClick={onCreate}
      >
        <svg
          className="oysterun-explorer-add-folder-icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M3.75 6.75A2.25 2.25 0 0 1 6 4.5h3.1c.6 0 1.17.24 1.59.66l1.15 1.15c.14.14.33.22.53.22H18A2.25 2.25 0 0 1 20.25 8.78v7.47A2.25 2.25 0 0 1 18 18.5H6a2.25 2.25 0 0 1-2.25-2.25v-9.5Z"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
          />
          <path
            d="M12 10.25v5.5M9.25 13h5.5"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
          />
        </svg>
      </button>
    </header>
  );
}

const parseReturnPath = (value: string | null, sessionId: string): string => {
  const fallback = `/app/sessions/${encodeURIComponent(sessionId)}/chat`;
  if (!value) return fallback;
  try {
    const parsed = new URL(value, window.location.origin);
    return parsed.origin === window.location.origin && parsed.pathname === fallback
      ? `${parsed.pathname}${parsed.search}`
      : fallback;
  } catch {
    return fallback;
  }
};

const buildExplorerUrl = (
  sessionId: string,
  path: string,
  query: string,
  returnPath: string | null,
  focusEventId: string | null
): string => {
  const params = new URLSearchParams();
  if (path) params.set('path', path);
  if (query) params.set('q', query);
  if (returnPath) params.set('return_path', returnPath);
  if (focusEventId) params.set('focus_event_id', focusEventId);
  const search = params.toString();
  return `/app/sessions/${encodeURIComponent(sessionId)}/explorer${search ? `?${search}` : ''}`;
};

export function ExplorerSurface() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const sessionId = getOysterunHostSessionIdFromPathname(location.pathname) ?? '';
  const routePath = searchParams.get('path')?.trim() ?? '';
  const routeQuery = searchParams.get('q') ?? '';
  const explicitReturnPath = searchParams.has('return_path')
    ? parseReturnPath(searchParams.get('return_path'), sessionId)
    : null;
  const returnPath = explicitReturnPath ?? parseReturnPath(null, sessionId);
  const focusEventId = searchParams.get('focus_event_id')?.trim() || null;
  const [sessionFolder, setSessionFolder] = useState<{
    sessionId: string;
    path: string;
    entryPath: string;
  } | null>(null);
  const [folderError, setFolderError] = useState('');
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  const explorerRef = useRef<ExplorerViewHandle>(null);
  const entryPathRef = useRef({
    sessionId,
    path: routePath || getOysterunRouteCPathMemory().explorerPath,
  });
  if (entryPathRef.current.sessionId !== sessionId) {
    entryPathRef.current = {
      sessionId,
      path: routePath || getOysterunRouteCPathMemory().explorerPath,
    };
  }

  useEffect(() => {
    if (folderError && sessionFolder) showOysterunShellNotice(folderError, { error: true });
  }, [folderError, sessionFolder]);
  useEffect(() => {
    if (notice) showOysterunShellNotice(notice.message, { error: notice.error });
  }, [notice]);

  useEffect(() => {
    let active = true;
    setSessionFolder(null);
    setFolderError('');
    getOysterunCurrentSessionFolder()
      .then((path) => {
        if (active) {
          setSessionFolder({
            sessionId,
            path,
            entryPath: entryPathRef.current.path || path,
          });
        }
      })
      .catch((error: unknown) => {
        if (active) setFolderError(oysterunTranslateUserError(error, { isUpload: false }));
      });
    return () => {
      active = false;
    };
  }, [sessionId]);

  const context = useMemo<ExplorerRouteContext>(
    () => ({
      sessionId,
      roomId: null,
      origin: 'chat',
      returnPath,
      focusEventId,
    }),
    [focusEventId, returnPath, sessionId]
  );

  const adapter = useMemo(createExplorerHostAdapter, []);

  const callbacks = useMemo<ExplorerCallbacks>(
    () => ({
      navigate(intent: ExplorerNavigationIntent) {
        navigate(
          buildExplorerUrl(sessionId, intent.path, intent.query, explicitReturnPath, focusEventId),
          {
            replace: intent.history === 'replace',
          }
        );
      },
      rememberPath(path) {
        rememberOysterunRouteCExplorerPath(path);
      },
      openFilePreview(path, _context, options) {
        const previewReturnPath = options?.parentPath
          ? buildExplorerUrl(sessionId, options.parentPath, '', explicitReturnPath, focusEventId)
          : location.pathname + location.search;
        if (options?.parentPath) navigate(previewReturnPath);
        const params = new URLSearchParams({
          path,
          mode: 'rendered',
          return_path: previewReturnPath,
        });
        navigate(
          `/app/sessions/${encodeURIComponent(sessionId)}/file-preview?${params.toString()}`,
          options?.parentPath ? { state: { oysterunPreviewReturnViaHistory: true } } : undefined
        );
      },
      insertPathToComposer(path) {
        const target = new URL(returnPath, window.location.origin);
        target.searchParams.set('insert_path', path);
        if (focusEventId) target.searchParams.set('focus_event_id', focusEventId);
        navigate(`${target.pathname}${target.search}`);
      },
      returnToChat() {
        const target = new URL(returnPath, window.location.origin);
        if (focusEventId) target.searchParams.set('focus_event_id', focusEventId);
        navigate(`${target.pathname}${target.search}`);
      },
      async copyText(text) {
        await navigator.clipboard.writeText(text);
      },
      notify(message, error) {
        setNotice({ message, error: error === true });
      },
    }),
    [
      explicitReturnPath,
      focusEventId,
      location.pathname,
      location.search,
      navigate,
      returnPath,
      sessionId,
    ]
  );

  const renderRouteState = (state: 'loading' | 'error', message: string) => (
    <section
      className="oysterun-session-surface oysterun-explorer-surface"
      data-oysterun-explorer-route-state={state}
      data-oysterun-session-surface="explorer"
    >
      <ExplorerTopbar
        path={routePath || getOysterunRouteCPathMemory().explorerPath}
        createDisabled
        onReturn={() => callbacks.returnToChat?.(context)}
      />
      <SessionSurfaceStatus />
      <div className="oysterun-explorer-content">
        <div
          className="oysterun-explorer-route-state"
          data-error={String(state === 'error')}
          role="status"
        >
          {message}
        </div>
      </div>
    </section>
  );

  if (!sessionId) return renderRouteState('error', 'Session unavailable.');
  if (sessionFolder?.sessionId !== sessionId) {
    return renderRouteState(
      folderError ? 'error' : 'loading',
      folderError || 'Loading Explorer...'
    );
  }

  const initialPath = routePath || sessionFolder.entryPath;
  const chatPath = getOysterunHostSessionChatPath() ?? returnPath;

  return (
    <section
      className="oysterun-session-surface oysterun-explorer-surface"
      data-oysterun-session-surface="explorer"
    >
      <ExplorerTopbar
        path={initialPath}
        onCreate={() => explorerRef.current?.openCreateFolder()}
        onReturn={() => callbacks.returnToChat?.(context)}
      />
      <SessionSurfaceStatus />
      <div className="oysterun-explorer-content" data-oysterun-explorer-chat-return={chatPath}>
        <ExplorerView
          ref={explorerRef}
          adapter={adapter}
          callbacks={callbacks}
          context={context}
          initialPath={initialPath}
          initialQuery={routeQuery}
          homePath="/"
        />
      </div>
    </section>
  );
}
