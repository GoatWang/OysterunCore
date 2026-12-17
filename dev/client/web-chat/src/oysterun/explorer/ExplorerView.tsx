import { OysterunMoreButton } from '../OysterunControls';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  buildExplorerBreadcrumbs,
  buildExplorerNavigationIntent,
  EXPLORER_PAGE_LIMIT,
  EXPLORER_SEARCH_DEBOUNCE_MS,
  explorerHostErrorText,
  isExplorerPathLike,
  mergeExplorerPages,
  resolveExplorerPathCandidate,
} from './model';
import type {
  ExplorerCallbacks,
  ExplorerEntry,
  ExplorerFolderPage,
  ExplorerHostAdapter,
  ExplorerPathValidation,
  ExplorerRouteContext,
  ExplorerViewHandle,
} from './types';
import { showOysterunShellNotice } from '../OysterunShellNotice';

type ExplorerViewProps = {
  adapter: ExplorerHostAdapter;
  callbacks: ExplorerCallbacks;
  context: ExplorerRouteContext;
  initialPath: string;
  initialQuery?: string;
  homePath?: string;
  absoluteBreadcrumbs?: boolean;
  pageLimit?: number;
  consumer?: 'explorer' | 'folder-picker';
  onSelectFolder?: (path: string) => void | Promise<void>;
  pickerTarget?: string;
};

type ContextMenuState = {
  entry: ExplorerEntry;
  x: number;
  y: number;
  content: string | null;
  loadingContent: boolean;
  positioned: boolean;
};

type FolderAccessIssue = {
  mode: 'denied';
  path: string;
};

const CONTEXT_MENU_VIEWPORT_GAP = 12;

const emptyPage = (path: string, limit: number): ExplorerFolderPage => ({
  path,
  parent: null,
  entries: [],
  offset: 0,
  limit,
  has_more: false,
});
function messageFromError(error: unknown): string {
  const message = explorerHostErrorText(error).trim();
  return message || 'Could not load this folder.';
}

function pathValidationMessageFromError(error: unknown): string {
  const data =
    error && typeof error === 'object' && 'data' in error
      ? (error as { data?: unknown }).data
      : undefined;
  const code =
    data && typeof data === 'object' && 'code' in data
      ? String((data as { code?: unknown }).code || '')
      : '';
  if (code === 'path_not_found') {
    return 'Nothing exists at this path. Check the spelling, or paste the folder that should contain it.';
  }
  if (
    code === 'path_access_denied' ||
    code === 'folder_access_denied'
  ) {
    return 'Oysterun does not have permission to open this path on the Host computer.';
  }
  if (code === 'path_type_unsupported') {
    return 'This path is not a file or folder that Explorer can open.';
  }
  return 'Explorer could not open this path. Try again.';
}

function folderAccessIssueFromError(error: unknown): FolderAccessIssue | null {
  const data =
    error && typeof error === 'object' && 'data' in error
      ? (error as { data?: unknown }).data
      : undefined;
  if (!data || typeof data !== 'object') return null;
  const payload = data as { code?: unknown; path?: unknown; platform?: unknown; reason?: unknown };
  if (payload.platform !== 'darwin') return null;
  if (payload.code !== 'folder_access_denied') return null;
  return {
    mode: 'denied',
    path: typeof payload.path === 'string' ? payload.path : '',
  };
}

export const ExplorerView = forwardRef<ExplorerViewHandle, ExplorerViewProps>(function ExplorerView(
  {
    adapter,
    callbacks,
    context,
    initialPath,
    initialQuery = '',
    homePath = '/',
    absoluteBreadcrumbs = false,
    pageLimit = EXPLORER_PAGE_LIMIT,
    consumer = 'explorer',
    onSelectFolder,
    pickerTarget = '',
  },
  ref
) {
  const folderPicker = consumer === 'folder-picker';
  const [path, setPath] = useState(initialPath);
  const [query, setQuery] = useState(initialQuery);
  const [searchDraft, setSearchDraft] = useState(initialQuery);
  const [page, setPage] = useState<ExplorerFolderPage>(() => emptyPage(initialPath, pageLimit));
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [createError, setCreateError] = useState('');
  const [saving, setSaving] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pathSuggestion, setPathSuggestion] = useState('');
  const [pathSuggestionKind, setPathSuggestionKind] = useState<'directory' | 'file'>('directory');
  const [pathSuggestionParent, setPathSuggestionParent] = useState('');
  const [pathError, setPathError] = useState('');
  const [pathChecking, setPathChecking] = useState(false);
  const [composing, setComposing] = useState(false);
  const [folderAccessIssue, setFolderAccessIssue] = useState<FolderAccessIssue | null>(null);
  const dataGeneration = useRef(0);
  const loadMoreController = useRef<AbortController | null>(null);
  const pathValidationGeneration = useRef(0);
  const pathValidationController = useRef<AbortController | null>(null);
  const validatedPathDraft = useRef('');
  const contextMenuGeneration = useRef(0);
  const contextMenuController = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const explorerEntryRecordedRef = useRef(false);
  const initialRoute = useRef({ path: initialPath, query: initialQuery });
  const currentRoute = useRef({ path, query });
  const callbacksRef = useRef(callbacks);
  const contextRef = useRef(context);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const breadcrumbsRef = useRef<HTMLDivElement>(null);
  callbacksRef.current = callbacks;
  contextRef.current = context;
  currentRoute.current = { path, query };
  useEffect(() => {
    if (error) showOysterunShellNotice(error, { error: true });
  }, [error]);

  const invalidateActiveDataRequests = useCallback(() => {
    dataGeneration.current += 1;
    loadMoreController.current?.abort();
    loadMoreController.current = null;
    setLoadingMore(false);
    pathValidationGeneration.current += 1;
    pathValidationController.current?.abort();
    pathValidationController.current = null;
    setPathChecking(false);
  }, []);

  useEffect(() => {
    if (initialRoute.current.path !== initialPath || initialRoute.current.query !== initialQuery) {
      if (
        currentRoute.current.path !== initialPath ||
        currentRoute.current.query !== initialQuery
      ) {
        invalidateActiveDataRequests();
      }
      initialRoute.current = { path: initialPath, query: initialQuery };
    }
    setPath(initialPath);
    setQuery(initialQuery);
    setSearchDraft(initialQuery);
  }, [initialPath, initialQuery, invalidateActiveDataRequests]);

  useEffect(() => {
    const controller = new AbortController();
    loadMoreController.current?.abort();
    loadMoreController.current = null;
    setLoadingMore(false);
    const generation = ++dataGeneration.current;
    setLoading(true);
    setError('');
    setFolderAccessIssue(null);
    setContextMenu(null);
    const isInitialExplorerEntry =
      consumer === 'explorer' &&
      !query &&
      refreshKey === 0 &&
      !explorerEntryRecordedRef.current;
    void adapter
      .readFolder({
        path,
        query,
        offset: 0,
        limit: pageLimit,
        consumer,
        ...(isInitialExplorerEntry ? { entry: true } : {}),
        signal: controller.signal,
      })
      .then((nextPage) => {
        if (controller.signal.aborted || generation !== dataGeneration.current) return;
        if (isInitialExplorerEntry) {
          explorerEntryRecordedRef.current = true;
        }
        setPage(nextPage);
        callbacksRef.current.rememberPath?.(nextPage.path, contextRef.current);
      })
      .catch((nextError: unknown) => {
        if (controller.signal.aborted || generation !== dataGeneration.current) return;
        setPage(emptyPage(path, pageLimit));
        const accessIssue = folderAccessIssueFromError(nextError);
        setFolderAccessIssue(folderPicker ? null : accessIssue);
        setError(folderPicker || !accessIssue ? messageFromError(nextError) : '');
      })
      .finally(() => {
        if (!controller.signal.aborted && generation === dataGeneration.current) setLoading(false);
      });
    return () => controller.abort();
  }, [adapter, consumer, folderPicker, pageLimit, path, query, refreshKey]);

  useEffect(
    () => () => {
      dataGeneration.current += 1;
      loadMoreController.current?.abort();
      loadMoreController.current = null;
      pathValidationController.current?.abort();
      pathValidationController.current = null;
      contextMenuGeneration.current += 1;
      contextMenuController.current?.abort();
      contextMenuController.current = null;
    },
    []
  );

  useEffect(() => {
    if (composing || (!folderPicker && isExplorerPathLike(searchDraft)) || searchDraft === query)
      return undefined;
    const timer = window.setTimeout(() => {
      invalidateActiveDataRequests();
      setQuery(searchDraft);
      void callbacksRef.current.navigate(
        buildExplorerNavigationIntent({
          path,
          query: searchDraft,
          reason: 'query',
          context: contextRef.current,
        })
      );
    }, EXPLORER_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [composing, folderPicker, invalidateActiveDataRequests, path, query, searchDraft]);

  useEffect(() => {
    if (folderPicker || composing || !isExplorerPathLike(searchDraft)) {
      pathValidationGeneration.current += 1;
      pathValidationController.current?.abort();
      pathValidationController.current = null;
      setPathChecking(false);
      setPathSuggestion('');
      setPathSuggestionKind('directory');
      setPathSuggestionParent('');
      validatedPathDraft.current = '';
      return undefined;
    }
    const candidate = resolveExplorerPathCandidate(searchDraft, path);
    if (!candidate) {
      setPathChecking(false);
      setPathSuggestion('');
      setPathSuggestionKind('directory');
      setPathSuggestionParent('');
      validatedPathDraft.current = '';
      setPathError('Enter an absolute path or a path relative to the current folder.');
      return undefined;
    }
    pathValidationGeneration.current += 1;
    const generation = pathValidationGeneration.current;
    const controller = new AbortController();
    pathValidationController.current?.abort();
    pathValidationController.current = controller;
    setPathChecking(true);
    setPathSuggestion(candidate);
    setPathSuggestionKind('directory');
    setPathSuggestionParent('');
    validatedPathDraft.current = '';
    setPathError('');
    const timer = window.setTimeout(() => {
      const validate = adapter.validateFolder
        ? adapter.validateFolder(candidate, controller.signal)
        : Promise.resolve<ExplorerPathValidation>({
            status: 'valid_directory',
            path: candidate,
          });
      validate
        .then((validated) => {
          if (controller.signal.aborted || generation !== pathValidationGeneration.current) return;
          setPathSuggestion(validated.path);
          setPathSuggestionKind(validated.status === 'valid_file' ? 'file' : 'directory');
          setPathSuggestionParent(validated.status === 'valid_file' ? validated.parent_path : '');
          validatedPathDraft.current = searchDraft;
          setPathChecking(false);
        })
        .catch((nextError: unknown) => {
          if (controller.signal.aborted || generation !== pathValidationGeneration.current) return;
          setPathSuggestion('');
          setPathSuggestionKind('directory');
          setPathSuggestionParent('');
          validatedPathDraft.current = '';
          setPathChecking(false);
          setPathError(pathValidationMessageFromError(nextError));
        });
    }, EXPLORER_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [adapter, composing, folderPicker, path, searchDraft]);

  useEffect(() => {
    if (!contextMenu) return undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    const closeOutside = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(null);
    };
    document.addEventListener('keydown', closeOnEscape);
    document.addEventListener('pointerdown', closeOutside);
    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || !contextMenuRef.current) return;
    const rect = contextMenuRef.current.getBoundingClientRect();
    const maxLeft = Math.max(
      CONTEXT_MENU_VIEWPORT_GAP,
      window.innerWidth - rect.width - CONTEXT_MENU_VIEWPORT_GAP
    );
    const maxTop = Math.max(
      CONTEXT_MENU_VIEWPORT_GAP,
      window.innerHeight - rect.height - CONTEXT_MENU_VIEWPORT_GAP
    );
    const x = Math.min(Math.max(contextMenu.x, CONTEXT_MENU_VIEWPORT_GAP), maxLeft);
    const y = Math.min(Math.max(contextMenu.y, CONTEXT_MENU_VIEWPORT_GAP), maxTop);
    if (contextMenu.positioned && x === contextMenu.x && y === contextMenu.y) return;
    setContextMenu((current) => (current ? { ...current, positioned: true, x, y } : current));
  }, [contextMenu]);

  const navigate = useCallback(
    (nextPath: string, reason: 'folder' | 'breadcrumb' | 'parent' | 'path') => {
      const intent = buildExplorerNavigationIntent({
        path: nextPath,
        query: '',
        reason,
        context: contextRef.current,
      });
      invalidateActiveDataRequests();
      setPath(intent.path);
      setQuery('');
      setSearchDraft('');
      setPathSuggestion('');
      setPathSuggestionKind('directory');
      setPathSuggestionParent('');
      setPathError('');
      void callbacksRef.current.navigate(intent);
    },
    [invalidateActiveDataRequests]
  );

  const copyDemoAgent = useCallback(async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setCreateError('');
    try {
      const result = await adapter.copyDemoAgent({ parentPath: path });
      setCreateOpen(false);
      setFolderName('');
      callbacksRef.current.notify?.(
        'Demo agent copied. Open Session Setup to start from this folder.'
      );
      navigate(result.path, 'folder');
    } catch (nextError) {
      // P786 (P449 C02): a Host error is only the page-top notice, above the open dialog, like Create folder.
      showOysterunShellNotice(messageFromError(nextError), { error: true });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [adapter, navigate, path]);

  useImperativeHandle(
    ref,
    () => ({
      openCreateFolder: () => {
        setCreateError('');
        setCreateOpen(true);
      },
      copyDemoAgent,
    }),
    [copyDemoAgent]
  );

  const breadcrumbs = useMemo(
    () => buildExplorerBreadcrumbs(page.path || path, homePath, absoluteBreadcrumbs),
    [absoluteBreadcrumbs, homePath, page.path, path]
  );

  useLayoutEffect(() => {
    const revealCurrent = () => {
      const node = breadcrumbsRef.current;
      if (node) node.scrollLeft = node.scrollWidth;
    };
    revealCurrent();
  }, [breadcrumbs]);

  const submitPath = async () => {
    const candidate = pathSuggestion || resolveExplorerPathCandidate(searchDraft, path);
    if (!candidate) {
      setPathError('Enter an absolute path or a path relative to the current folder.');
      return;
    }
    if (
      pathSuggestion &&
      validatedPathDraft.current === searchDraft &&
      !pathChecking &&
      !pathError
    ) {
      if (pathSuggestionKind === 'file') {
        void callbacksRef.current.openFilePreview(pathSuggestion, contextRef.current, {
          parentPath: pathSuggestionParent,
        });
      } else {
        navigate(pathSuggestion, 'path');
      }
      return;
    }
    pathValidationGeneration.current += 1;
    const generation = pathValidationGeneration.current;
    const controller = new AbortController();
    pathValidationController.current?.abort();
    pathValidationController.current = controller;
    setPathChecking(true);
    setPathError('');
    try {
      const validated = adapter.validateFolder
        ? await adapter.validateFolder(candidate, controller.signal)
        : ({ status: 'valid_directory', path: candidate } satisfies ExplorerPathValidation);
      if (controller.signal.aborted || generation !== pathValidationGeneration.current) return;
      setPathChecking(false);
      if (validated.status === 'valid_file') {
        void callbacksRef.current.openFilePreview(validated.path, contextRef.current, {
          parentPath: validated.parent_path,
        });
      } else {
        navigate(validated.path, 'path');
      }
    } catch (nextError) {
      if (controller.signal.aborted || generation !== pathValidationGeneration.current) return;
      setPathSuggestion('');
      setPathSuggestionKind('directory');
      setPathSuggestionParent('');
      validatedPathDraft.current = '';
      setPathChecking(false);
      setPathError(pathValidationMessageFromError(nextError));
    }
  };

  const submitFolder = async () => {
    if (savingRef.current) return;
    const name = folderName.trim();
    if (!name) {
      setCreateError('Folder name required');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setCreateError('');
    try {
      const result = await adapter.createFolder({ parentPath: path, folderName: name });
      setCreateOpen(false);
      setFolderName('');
      callbacksRef.current.notify?.(`Created folder ${result.folderName || name}`);
      setRefreshKey((value) => value + 1);
    } catch (nextError) {
      showOysterunShellNotice(messageFromError(nextError), { error: true });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const loadMore = async () => {
    if (loadingMore || !page.has_more) return;
    const generation = dataGeneration.current;
    const requestPath = path;
    const requestQuery = query;
    const controller = new AbortController();
    loadMoreController.current?.abort();
    loadMoreController.current = controller;
    setLoadingMore(true);
    setError('');
    try {
      const nextPage = await adapter.readFolder({
        path: requestPath,
        query: requestQuery,
        offset: page.next_offset ?? page.entries.length,
        limit: page.limit || pageLimit,
        consumer,
        entry: false,
        signal: controller.signal,
      });
      if (controller.signal.aborted || generation !== dataGeneration.current) return;
      setPage((current) =>
        current.path === requestPath ? mergeExplorerPages(current, nextPage) : current
      );
    } catch (nextError) {
      if (controller.signal.aborted || generation !== dataGeneration.current) return;
      setError(messageFromError(nextError));
    } finally {
      if (loadMoreController.current === controller) loadMoreController.current = null;
      if (!controller.signal.aborted && generation === dataGeneration.current) {
        setLoadingMore(false);
      }
    }
  };

  const openContextMenu = (entry: ExplorerEntry, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      entry,
      x: event.clientX + 6,
      y: event.clientY + 6,
      content: null,
      loadingContent: entry.kind === 'file' && Boolean(adapter.readFileText),
      positioned: false,
    });
    if (entry.kind === 'file' && adapter.readFileText) {
      contextMenuGeneration.current += 1;
      const generation = contextMenuGeneration.current;
      const controller = new AbortController();
      contextMenuController.current?.abort();
      contextMenuController.current = controller;
      void adapter
        .readFileText(entry.path, controller.signal)
        .then(({ text }) => {
          if (controller.signal.aborted || generation !== contextMenuGeneration.current) return;
          setContextMenu((current) =>
            current?.entry.path === entry.path
              ? { ...current, content: text, loadingContent: false }
              : current
          );
        })
        .catch(() => {
          if (controller.signal.aborted || generation !== contextMenuGeneration.current) return;
          setContextMenu((current) =>
            current?.entry.path === entry.path
              ? { ...current, content: null, loadingContent: false }
              : current
          );
        });
    }
  };

  const renderEntry = (entry: ExplorerEntry) => {
    const directory = entry.kind === 'directory';
    const hasOysterunConfig = directory && entry.has_oysterun_config === true;
    return (
      <article
        className="explorer-row explorer-row-table explorer-row-wrap-name"
        data-testid={`oysterun-browse-row-${entry.kind}`}
        data-oysterun-browse-entry-path={entry.path}
        data-oysterun-browse-entry-kind={entry.kind}
        key={`${entry.kind}:${entry.path}`}
      >
        <span
          className="explorer-row-icon"
          title={hasOysterunConfig ? 'Has .oysterun config' : directory ? 'Folder' : 'File'}
          aria-label={hasOysterunConfig ? 'Has .oysterun config' : directory ? 'Folder' : 'File'}
          data-oysterun-browse-icon-kind={
            hasOysterunConfig ? 'oysterun_config' : directory ? 'folder' : 'file'
          }
        >
          {hasOysterunConfig ? (
            <img
              className="explorer-row-oysterun-icon"
              src="/static/favicons/oysterun_explorer_row_icon_32.png"
              alt=""
              decoding="async"
            />
          ) : directory ? (
            '📁'
          ) : (
            '📄'
          )}
        </span>
        <button
          className="explorer-row-link"
          type="button"
          data-testid={`oysterun-browse-row-${entry.kind}-primary`}
          data-oysterun-browse-entry-path={entry.path}
          data-oysterun-browse-entry-kind={entry.kind}
          data-oysterun-browse-primary-action={directory ? 'open_directory' : 'open_file_preview'}
          onClick={() =>
            directory
              ? navigate(entry.path, 'folder')
              : void callbacks.openFilePreview(entry.path, context)
          }
        >
          <span className="explorer-row-name">{entry.name}</span>
        </button>
        {directory && folderPicker && onSelectFolder ? (
          <button
            className="explorer-row-create-btn"
            type="button"
            title="Use this folder"
            aria-label="Use this folder"
            data-testid="oysterun-folder-picker-row-use-this-folder"
            data-oysterun-browse-entry-path={entry.path}
            data-oysterun-folder-picker-target-input={pickerTarget}
            onClick={() => void onSelectFolder(entry.path)}
          >
            <svg className="explorer-row-create-icon" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 2.2v7.6L9.2 6 3 2.2z" />
            </svg>
          </button>
        ) : directory && context.origin === 'standalone' && callbacks.openSessionSetup ? (
          <button
            className="explorer-row-create-btn"
            type="button"
            title="Start session here"
            aria-label="Start session here"
            data-testid="oysterun-standalone-explorer-row-start-session-here"
            data-oysterun-browse-entry-path={entry.path}
            data-oysterun-normal-session-start-action="true"
            data-oysterun-chat-insert-action="false"
            onClick={() =>
              void (callbacks.openFolderStart ?? callbacks.openSessionSetup)?.(entry.path, context)
            }
          >
            <svg className="explorer-row-create-icon" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 2.2v7.6L9.2 6 3 2.2z" />
            </svg>
          </button>
        ) : null}
        {!folderPicker ? (
          <OysterunMoreButton
            className="explorer-row-menu-btn"
            type="button"
            title="More actions"
            aria-label={`More actions for ${entry.name}`}
            data-testid="oysterun-browse-row-menu"
            data-oysterun-browse-entry-path={entry.path}
            data-oysterun-browse-entry-kind={entry.kind}
            data-oysterun-browse-action="open-context-menu"
            data-oysterun-browse-menu-affordance="visible"
            onClick={(event) => openContextMenu(entry, event)}
           />
        ) : null}
      </article>
    );
  };

  return (
    <>
      <section
        id={folderPicker ? 'folder-picker-view' : 'explorer-view'}
        className="view view-page-scroll"
        data-oysterun-browse-consumer={
          folderPicker ? 'folder-picker' : `${context.origin}-explorer`
        }
      >
        <div className="explorer-grid">
          <section className="panel explorer-list-panel">
            <div className="panel-head">
              <div className="entries-header">
                <div className="entries-header-top">
                  <div className="entries-header-nav">
                    <button
                      className="explorer-back-btn"
                      type="button"
                      id="explorer-back-btn"
                      aria-label="Go to parent folder"
                      disabled={!page.parent}
                      onClick={() => page.parent && navigate(page.parent, 'parent')}
                    >
                      ‹
                    </button>
                    <div
                      className="explorer-breadcrumbs"
                      id="explorer-breadcrumbs"
                      ref={breadcrumbsRef}
                    >
                      <div className="explorer-breadcrumb-track">
                        {breadcrumbs.map((crumb, index) => (
                          <React.Fragment key={crumb.path}>
                            {index > 0 ? <span className="crumb-separator">/</span> : null}
                            {crumb.current ? (
                              <span className="crumb-current">{crumb.label}</span>
                            ) : (
                              <button
                                className="crumb-btn"
                                type="button"
                                onClick={() => navigate(crumb.path, 'breadcrumb')}
                              >
                                {crumb.label}
                              </button>
                            )}
                          </React.Fragment>
                        ))}
                      </div>
                    </div>
                    {folderPicker && onSelectFolder ? (
                      <div className="browse-header-actions" id="picker-header-actions">
                        <button
                          className="explorer-row-create-btn"
                          type="button"
                          title="Use this folder"
                          aria-label="Use this folder"
                          data-testid="oysterun-folder-picker-use-current-folder"
                          onClick={() => void onSelectFolder(path)}
                        >
                          <svg
                            className="explorer-row-create-icon"
                            viewBox="0 0 12 12"
                            aria-hidden="true"
                          >
                            <path d="M3 2.2v7.6L9.2 6 3 2.2z" />
                          </svg>
                        </button>
                        {pickerTarget !== 'create-agent-folder' ? (
                          <button
                            className="explorer-row-create-btn"
                            type="button"
                            title="Add folder here"
                            aria-label="Add folder here"
                            data-testid="oysterun-folder-picker-add-folder"
                            onClick={() => {
                              setCreateError('');
                              setCreateOpen(true);
                            }}
                          >
                            <svg
                              className="explorer-row-create-icon"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              <path
                                d="M3.75 6.75A2.25 2.25 0 0 1 6 4.5h3.1c.6 0 1.17.24 1.59.66l1.15 1.15c.14.14.33.22.53.22H18A2.25 2.25 0 0 1 20.25 8.78v7.47A2.25 2.25 0 0 1 18 18.5H6a2.25 2.25 0 0 1-2.25-2.25v-9.5Z"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                              />
                              <path
                                d="M12 10.25v5.5M9.25 13h5.5"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                              />
                            </svg>
                          </button>
                        ) : null}
                      </div>
                    ) : context.origin === 'standalone' && callbacks.openSessionSetup ? (
                      <div className="browse-header-actions" id="explorer-header-actions">
                        <button
                          className="explorer-row-create-btn"
                          type="button"
                          title="Start session here"
                          aria-label="Start session here"
                          data-testid="oysterun-standalone-explorer-start-session-here"
                          data-oysterun-normal-session-start-action="true"
                          data-oysterun-chat-insert-action="false"
                          onClick={() => void callbacks.openSessionSetup?.(path, context)}
                        >
                          <svg
                            className="explorer-row-create-icon"
                            viewBox="0 0 12 12"
                            aria-hidden="true"
                          >
                            <path d="M3 2.2v7.6L9.2 6 3 2.2z" />
                          </svg>
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="browse-search">
                  <input
                    id={folderPicker ? 'picker-search-input' : 'explorer-search-input'}
                    type="search"
                    placeholder={
                      folderPicker
                        ? 'Filter folders by name'
                        : 'Search, or paste a folder or file path'
                    }
                    value={searchDraft}
                    onChange={(event) => {
                      const value = event.target.value;
                      validatedPathDraft.current = '';
                      setPathSuggestion('');
                      setPathSuggestionKind('directory');
                      setPathSuggestionParent('');
                      setSearchDraft(value);
                      setPathError('');
                    }}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={(event) => {
                      setSearchDraft(event.currentTarget.value);
                      setComposing(false);
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key === 'Enter' &&
                        !folderPicker &&
                        !event.nativeEvent.isComposing &&
                        isExplorerPathLike(searchDraft)
                      ) {
                        event.preventDefault();
                        void submitPath();
                      }
                    }}
                  />
                  {pathChecking ? (
                    <div id="explorer-path-suggestion" className="explorer-path-suggestion">
                      <div className="explorer-path-suggestion-status">
                        Checking {pathSuggestion || searchDraft}
                      </div>
                    </div>
                  ) : null}
                  {!pathChecking && pathSuggestion ? (
                    <div id="explorer-path-suggestion" className="explorer-path-suggestion">
                      <button
                        className="explorer-path-suggestion-btn"
                        type="button"
                        onClick={() => void submitPath()}
                      >
                        {pathSuggestionKind === 'file' ? 'Open file' : 'Go to'}{' '}
                        <code>{pathSuggestion}</code>
                      </button>
                    </div>
                  ) : null}
                  {pathError ? (
                    <div
                      id={folderPicker ? 'picker-error' : 'explorer-error'}
                      className="error-box"
                    >
                      {pathError}
                    </div>
                  ) : null}
                  {folderAccessIssue ? (
                    <div
                      className="host-direct-access-card"
                      data-testid="oysterun-folder-access-card"
                    >
                      <div className="host-direct-access-head">
                        <div>
                          <span className="eyebrow">
                            macOS Permission Required
                          </span>
                          <div className="meta-text">
                            Oysterun cannot access this folder yet. Allow Node.js to access this folder, then retry.
                          </div>
                          <div className="meta-text">
                            If no prompt appears, open System Settings &gt; Privacy &amp; Security
                            &gt; Full Disk Access and allow Node.js / the terminal app running
                            Oysterun.
                          </div>
                        </div>
                        <span className="pill">macOS</span>
                      </div>
                      <div className="field" style={{ marginTop: 12 }}>
                        <div>Blocked Folder</div>
                        <div className="mono-path">{folderAccessIssue.path || '--'}</div>
                      </div>
                      <div className="toolbar" style={{ marginTop: 12 }}>
                        <button
                          className="btn-primary"
                          type="button"
                          onClick={async () => {
                            try {
                              await adapter.openPermissionsSettings?.();
                              callbacksRef.current.notify?.('System Settings opened');
                            } catch (nextError) {
                              callbacksRef.current.notify?.(messageFromError(nextError), true);
                            }
                          }}
                        >
                          Open System Settings
                        </button>
                        <button
                          className="btn-ghost"
                          type="button"
                          onClick={() => setRefreshKey((value) => value + 1)}
                        >
                          Retry
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
            <div
              className="explorer-list-body"
              id={folderPicker ? 'picker-list' : 'explorer-list'}
              aria-busy={loading}
            >
              {!folderAccessIssue &&
                (!loading &&
                page.entries.filter((entry) => !folderPicker || entry.kind === 'directory')
                  .length === 0 ? (
                  <div
                    className="empty-state explorer-empty-state"
                    data-oysterun-p311-explorer-empty-state="search_path_nav_create_demo_agent"
                  >
                    {folderPicker ? (
                      <div className="empty-copy">No visible subdirectories here.</div>
                    ) : (
                      <>
                        <strong>Open a folder</strong>
                        <div className="empty-copy">
                          Search or paste a folder path above, or create a demo agent.
                        </div>
                        <div className="surface-action-row explorer-empty-actions">
                          <button
                            className="btn-secondary"
                            type="button"
                            onClick={() => void copyDemoAgent()}
                          >
                            Create Demo Agent
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="explorer-table">
                    {page.entries
                      .filter((entry) => !folderPicker || entry.kind === 'directory')
                      .map(renderEntry)}
                    {page.has_more ? (
                      <div className="explorer-load-more-row">
                        <button
                          className="btn-ghost explorer-load-more-btn"
                          type="button"
                          disabled={loadingMore}
                          onClick={() => void loadMore()}
                        >
                          {loadingMore ? 'Loading...' : `Load next ${page.limit || pageLimit}`}
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))}
            </div>
          </section>
        </div>
      </section>

      {createOpen ? (
        <div
          id="browse-create-folder-backdrop"
          className="modal-backdrop sheet browse-create-folder-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !saving) setCreateOpen(false);
          }}
        >
          <div className="modal sheet narrow browse-create-folder-modal">
            <button
              className="modal-close-btn browse-create-folder-close-btn"
              id="browse-create-folder-close-btn"
              type="button"
              aria-label="Close"
              title="Close"
              disabled={saving}
              onClick={() => setCreateOpen(false)}
            >
              x
            </button>
            <div className="modal-scroll">
              <span className="eyebrow">Add Folder</span>
              <h2>Create subfolder</h2>
              <div className="field-hint">
                Create a new folder inside the current browse location and keep browsing here.
              </div>
              <div className="field" style={{ marginTop: 14 }}>
                <label>Parent Folder</label>
                <div className="mono-path browse-create-folder-parent-path">{path}</div>
              </div>
              <div className="field" style={{ marginTop: 14 }}>
                <label htmlFor="browse-create-folder-input">Folder Name</label>
                <input
                  id="browse-create-folder-input"
                  type="text"
                  placeholder="new-folder"
                  autoFocus
                  value={folderName}
                  disabled={saving}
                  onChange={(event) => {
                    setFolderName(event.target.value);
                    setCreateError('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void submitFolder();
                    }
                  }}
                />
              </div>
              {createError ? <div className="error-box">{createError}</div> : null}
            </div>
            <div className="modal-actions">
              <button
                className="btn-primary"
                type="button"
                disabled={saving}
                onClick={() => void submitFolder()}
              >
                {saving ? 'Creating...' : 'Create Folder'}
              </button>
              <button
                className="btn-secondary"
                type="button"
                disabled={saving}
                onClick={() => void copyDemoAgent()}
              >
                {saving ? 'Copying...' : 'Copy Demo Agent'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {contextMenu && !folderPicker ? (
        <div
          id="browse-context-menu"
          className="browse-context-menu"
          role="menu"
          aria-hidden="false"
          tabIndex={-1}
          ref={contextMenuRef}
          style={{
            left: contextMenu.x,
            top: contextMenu.y,
            visibility: contextMenu.positioned ? 'visible' : 'hidden',
          }}
        >
          <button
            className="browse-context-menu-item"
            type="button"
            role="menuitem"
            data-testid="oysterun-browse-context-copy-path"
            data-oysterun-browse-entry-path={contextMenu.entry.path}
            data-oysterun-browse-entry-kind={contextMenu.entry.kind}
            data-oysterun-path-action="copy_path"
            data-oysterun-path-clipboard-only="true"
            data-oysterun-route-mutation="false"
            data-oysterun-composer-mutation="false"
            onClick={async () => {
              try {
                await callbacks.copyText(contextMenu.entry.path, 'path');
                callbacksRef.current.notify?.('Path copied');
                setContextMenu(null);
              } catch (nextError) {
                callbacksRef.current.notify?.(messageFromError(nextError), true);
              }
            }}
          >
            Copy path
          </button>
          {contextMenu.entry.kind === 'file' && adapter.readFileText ? (
            <button
              className="browse-context-menu-item"
              type="button"
              role="menuitem"
              disabled={contextMenu.loadingContent || contextMenu.content === null}
              data-testid="oysterun-browse-context-copy-content"
              data-oysterun-browse-entry-path={contextMenu.entry.path}
              data-oysterun-browse-entry-kind={contextMenu.entry.kind}
              data-oysterun-path-action="copy_content"
              data-oysterun-path-clipboard-only="true"
              data-oysterun-route-mutation="false"
              data-oysterun-composer-mutation="false"
              onClick={async () => {
                if (contextMenu.content === null) return;
                try {
                  await callbacks.copyText(contextMenu.content, 'content');
                  callbacksRef.current.notify?.('Content copied');
                  setContextMenu(null);
                } catch (nextError) {
                  callbacksRef.current.notify?.(messageFromError(nextError), true);
                }
              }}
            >
              {contextMenu.loadingContent ? 'Loading content...' : 'Copy content'}
            </button>
          ) : null}
          {context.origin === 'chat' && callbacks.insertPathToComposer ? (
            <button
              className="browse-context-menu-item"
              type="button"
              role="menuitem"
              data-testid="oysterun-browse-context-insert-path"
              data-oysterun-browse-entry-path={contextMenu.entry.path}
              data-oysterun-browse-entry-kind={contextMenu.entry.kind}
              data-oysterun-path-action="insert_path_to_prompt"
              data-oysterun-path-chat-origin-only="true"
              data-oysterun-path-insert-target-composer="clean_session_chat"
              data-oysterun-normal-session-start-action="false"
              onClick={async () => {
                try {
                  await callbacks.insertPathToComposer?.(contextMenu.entry.path, context);
                  setContextMenu(null);
                } catch (nextError) {
                  callbacksRef.current.notify?.(messageFromError(nextError), true);
                }
              }}
            >
              Insert path to prompt
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
});
