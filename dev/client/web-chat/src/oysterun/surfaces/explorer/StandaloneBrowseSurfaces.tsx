import { OysterunArrow } from '../../OysterunControls';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { buildFolderSessionsUrl, ExplorerView } from '../../explorer';
import type {
  ExplorerCallbacks,
  ExplorerNavigationIntent,
  ExplorerRouteContext,
  ExplorerViewHandle,
} from '../../explorer';
import { oysterunHostPageErrorText, requestOysterunSessionSurface } from '../../OysterunHostClient';
import { oysterunHostActionErrorText } from '../../oysterunUserError';
import { SessionSurfaceStatus } from '../SessionSurfaceStatus';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import {
  armHostPreferencesDraftReturn,
  isHostPreferencesSelfPath,
  useHostPreferencesSubRouteDraftGuard,
} from '../settings/hostPreferencesDraftHandoff';
import { OysterunPageSidebarToggle } from '../../OysterunSessionSwitcher';
import { createExplorerHostAdapter } from './ExplorerHostAdapter';
import { folderHasRetainedHistory } from './FolderSessionsEntry';

import './ExplorerSurface.css';
import './StandaloneBrowseSurfaces.css';

type BrowseRootsResponse = {
  roots?: { default?: string; home?: string };
};

type PickerTarget = 'create-agent-folder' | 'host-default-browse-path';

export const isStandaloneBrowseAppPath = (pathname = window.location.pathname): boolean => {
  const normalized = pathname.endsWith('/') && pathname !== '/' ? pathname.slice(0, -1) : pathname;
  return normalized === '/app/explorer' || normalized === '/app/folder-picker';
};

const clean = (value: string | null | undefined): string => String(value ?? '').trim();

// P581: the Host-wide Explorer keeps its own last location, separate from the
// per-Session In-Chat Explorer memory, so opening one never moves the other.
// Like the pre-P273 frontend, it lasts for this page load and starts at the
// Browse Root otherwise.
let rememberedStandaloneExplorerPath = '';

const buildExplorerUrl = (path: string, query: string, returnPath: string): string => {
  const params = new URLSearchParams();
  if (path) params.set('path', path);
  if (query) params.set('q', query);
  if (returnPath) params.set('return_path', returnPath);
  const search = params.toString();
  return `/app/explorer${search ? `?${search}` : ''}`;
};

const buildPickerUrl = (
  target: PickerTarget,
  path: string,
  query: string,
  returnPath: string
): string => {
  const params = new URLSearchParams({ target });
  if (path) params.set('path', path);
  if (query) params.set('q', query);
  if (returnPath) params.set('return_path', returnPath);
  return `/app/folder-picker?${params.toString()}`;
};

const normalizeGlobalReturn = (value: string, target: PickerTarget): string => {
  if (!value) return '';
  try {
    const parsed = new URL(value, window.location.origin);
    if (parsed.origin !== window.location.origin) return '';
    const allowedPath = target === 'create-agent-folder' ? '/app/session-setup' : '/app/settings';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return pathname === allowedPath ? `${pathname}${parsed.search}` : '';
  } catch {
    return '';
  }
};

const buildSessionSetupUrl = (folder: string): string =>
  `/app/session-setup?${new URLSearchParams({ folder })}`;

const fallbackForTarget = (target: PickerTarget): string =>
  target === 'create-agent-folder' ? '/app/session-setup' : '/app/settings';

function StandaloneTopbar({
  picker,
  pickerTarget,
  onBack,
  onCreate,
}: {
  picker: boolean;
  pickerTarget?: PickerTarget;
  onBack?: () => void;
  onCreate: () => void;
}) {
  return (
    <header className="oysterun-explorer-topbar oysterun-standalone-browse-topbar">
      {picker ? (
        <OysterunArrow type="button" aria-label="Return to previous page" onClick={onBack} />
      ) : (
        // P421: Explorer is a first-level page; Folder Picker keeps ←.
        <OysterunPageSidebarToggle />
      )}
      <div>
        <strong>{picker ? 'Folder Picker' : 'Explorer'}</strong>
        {picker ? <span>Choose a folder and return to the previous screen.</span> : null}
      </div>
      {(!picker || pickerTarget === 'create-agent-folder') && (
        <button
          type="button"
          aria-label="Create folder"
          data-testid={
            picker ? 'oysterun-folder-picker-topbar-add-folder' : 'oysterun-explorer-add-folder'
          }
          onClick={onCreate}
        >
          <svg className="oysterun-explorer-add-folder-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M3.75 6.75A2.25 2.25 0 0 1 6 4.5h3.1c.6 0 1.17.24 1.59.66l1.15 1.15c.14.14.33.22.53.22H18A2.25 2.25 0 0 1 20.25 8.78v7.47A2.25 2.25 0 0 1 18 18.5H6a2.25 2.25 0 0 1-2.25-2.25v-9.5Z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M12 10.25v5.5M9.25 13h5.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </header>
  );
}

const useBrowseRoots = () => {
  const [state, setState] = useState<{ root: string; home: string; error: string }>({
    root: '',
    home: '/',
    error: '',
  });
  useEffect(() => {
    let active = true;
    requestOysterunSessionSurface<BrowseRootsResponse>('/agents/catalog', { method: 'GET' })
      .then((catalog) => {
        if (!active) return;
        const home = clean(catalog.roots?.home) || '/';
        const root = clean(catalog.roots?.default) || clean(catalog.roots?.home);
        setState({ root, home, error: root ? '' : 'Default Browse Root is unavailable.' });
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            root: '',
            home: '/',
            error: oysterunHostPageErrorText(error),
          });
        }
      });
    return () => {
      active = false;
    };
  }, []);
  // P786 (P449 A46; Owner 2026-12-08 "the msg box on the top"): a Browse Root read failure is only a page-top
  // error notice; the content area stays blank, with no banner and no full-page error.
  useEffect(() => {
    if (state.error) showOysterunShellNotice(state.error, { error: true });
  }, [state.error]);
  return state;
};

export function StandaloneExplorerSurface() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const routePath = clean(params.get('path'));
  const routeQuery = params.get('q') ?? '';
  const returnPath = clean(params.get('return_path'));
  const roots = useBrowseRoots();
  const explorerRef = useRef<ExplorerViewHandle>(null);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  useEffect(() => {
    if (notice) showOysterunShellNotice(notice.message, { error: notice.error });
  }, [notice]);
  const adapter = useMemo(createExplorerHostAdapter, []);
  const initialPath = routePath || rememberedStandaloneExplorerPath || roots.root;
  const context = useMemo<ExplorerRouteContext>(
    () => ({ sessionId: '', origin: 'standalone', returnPath: returnPath || null }),
    [returnPath]
  );
  const callbacks = useMemo<ExplorerCallbacks>(
    () => ({
      navigate(intent: ExplorerNavigationIntent) {
        navigate(buildExplorerUrl(intent.path, intent.query, returnPath), {
          replace: intent.history === 'replace',
        });
      },
      rememberPath(path) {
        const normalizedPath = clean(path);
        if (normalizedPath) rememberedStandaloneExplorerPath = normalizedPath;
      },
      openFilePreview(path, _context, options) {
        const previewReturnPath = options?.parentPath
          ? buildExplorerUrl(options.parentPath, '', returnPath)
          : `${location.pathname}${location.search}`;
        if (options?.parentPath) navigate(previewReturnPath);
        const previewParams = new URLSearchParams({
          path,
          mode: 'rendered',
          return_path: previewReturnPath,
        });
        navigate(
          `/app/file-preview?${previewParams.toString()}`,
          options?.parentPath ? { state: { oysterunPreviewReturnViaHistory: true } } : undefined
        );
      },
      openSessionSetup(path) {
        navigate(buildSessionSetupUrl(path));
      },
      // Folder-row ▶: folders with retained History open the folder Session
      // page; folders without History go straight to Session Setup.
      async openFolderStart(path) {
        let hasHistory: boolean;
        try {
          hasHistory = await folderHasRetainedHistory(path);
        } catch (error) {
          setNotice({
            message: oysterunHostActionErrorText("Couldn't open this folder's Session", error, {
              isUpload: false,
            }),
            error: true,
          });
          return;
        }
        navigate(
          hasHistory
            ? buildFolderSessionsUrl(path, `${location.pathname}${location.search}`)
            : buildSessionSetupUrl(path)
        );
      },
      async copyText(text) {
        await navigator.clipboard.writeText(text);
      },
      notify(message, error) {
        setNotice({ message, error: error === true });
      },
    }),
    [location.pathname, location.search, navigate, returnPath]
  );

  return (
    <main className="oysterun-session-surface oysterun-explorer-surface oysterun-standalone-browse">
      <StandaloneTopbar
        picker={false}
        onCreate={() => explorerRef.current?.openCreateFolder()}
      />
      <SessionSurfaceStatus />
      <div className="oysterun-explorer-content">
        {initialPath ? (
          <ExplorerView
            ref={explorerRef}
            adapter={adapter}
            callbacks={callbacks}
            context={context}
            initialPath={initialPath}
            initialQuery={routeQuery}
            homePath={roots.home}
            absoluteBreadcrumbs
          />
        ) : roots.error ? null : (
          <div className="oysterun-explorer-route-state" data-error="false">
            Loading Explorer...
          </div>
        )}
      </div>
    </main>
  );
}

export function FolderPickerSurface() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const rawTarget = clean(params.get('target'));
  const target: PickerTarget | null =
    rawTarget === 'create-agent-folder' || rawTarget === 'host-default-browse-path'
      ? rawTarget
      : null;
  const routePath = clean(params.get('path'));
  const routeQuery = params.get('q') ?? '';
  const returnPath = target ? normalizeGlobalReturn(clean(params.get('return_path')), target) : '';
  const cancelTarget = target ? returnPath || fallbackForTarget(target) : '';
  const hostPreferencesPicker =
    target === 'host-default-browse-path' && isHostPreferencesSelfPath(cancelTarget);
  const hostPreferencesGuard = useHostPreferencesSubRouteDraftGuard(
    'folder-picker',
    hostPreferencesPicker
  );
  const roots = useBrowseRoots();
  const explorerRef = useRef<ExplorerViewHandle>(null);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  useEffect(() => {
    if (notice) showOysterunShellNotice(notice.message, { error: notice.error });
  }, [notice]);
  const adapter = useMemo(createExplorerHostAdapter, []);
  const initialPath = routePath || roots.root;
  const context = useMemo<ExplorerRouteContext>(
    () => ({ sessionId: '', origin: 'standalone', returnPath: returnPath || null }),
    [returnPath]
  );

  useEffect(() => {
    if (!target) navigate('/app/sessions?notice=invalid_folder_picker_target', { replace: true });
  }, [navigate, target]);

  if (!target) return null;
  const selectFolder = (path: string) => {
    const destination = new URL(fallbackForTarget(target), window.location.origin);
    const draftId = new URL(cancelTarget, window.location.origin).searchParams.get(
      'folder_picker_draft'
    );
    if (draftId) destination.searchParams.set('folder_picker_draft', draftId);
    if (target === 'create-agent-folder') destination.searchParams.set('folder', path);
    else destination.searchParams.set('folder_picker_path', path);
    if (hostPreferencesPicker) armHostPreferencesDraftReturn('folder-picker');
    navigate(`${destination.pathname}${destination.search}`);
  };
  const callbacks: ExplorerCallbacks = {
    navigate(intent) {
      navigate(buildPickerUrl(target, intent.path, intent.query, returnPath), {
        replace: intent.history === 'replace',
      });
    },
    openFilePreview() {},
    async copyText(text) {
      await navigator.clipboard.writeText(text);
    },
    notify(message, error) {
      setNotice({ message, error: error === true });
    },
  };

  return (
    <main className="oysterun-session-surface oysterun-explorer-surface oysterun-standalone-browse oysterun-folder-picker-surface">
      <StandaloneTopbar
        picker
        pickerTarget={target}
        onBack={() => {
          if (hostPreferencesPicker) armHostPreferencesDraftReturn('folder-picker');
          navigate(cancelTarget);
        }}
        onCreate={() => explorerRef.current?.openCreateFolder()}
      />
      <SessionSurfaceStatus />
      <div className="oysterun-explorer-content">
        {initialPath ? (
          <ExplorerView
            ref={explorerRef}
            adapter={adapter}
            callbacks={callbacks}
            context={context}
            initialPath={initialPath}
            initialQuery={routeQuery}
            homePath={roots.home}
            absoluteBreadcrumbs
            consumer="folder-picker"
            onSelectFolder={selectFolder}
            pickerTarget={target}
          />
        ) : roots.error ? null : (
          <div className="oysterun-explorer-route-state" data-error="false">
            Loading folders...
          </div>
        )}
      </div>
      {hostPreferencesGuard.blocker}
      {hostPreferencesGuard.dialog}
    </main>
  );
}
