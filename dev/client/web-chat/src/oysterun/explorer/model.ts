import type {
  ExplorerEntry,
  ExplorerFolderPage,
  ExplorerNavigationIntent,
  ExplorerRouteContext,
} from './types';
import { oysterunTranslateUserError } from '../oysterunUserError';

export const EXPLORER_PAGE_LIMIT = 100;
export const EXPLORER_SEARCH_DEBOUNCE_MS = 300;

export function explorerHostErrorText(reason: unknown): string {
  return oysterunTranslateUserError(reason);
}

export type ExplorerBreadcrumb = {
  label: string;
  path: string;
  current: boolean;
};

export function normalizeExplorerAbsolutePath(value: string): string {
  const rawPath = String(value || '').trim();
  if (!rawPath.startsWith('/')) return '';
  const parts: string[] = [];
  rawPath.split('/').forEach((segment) => {
    if (!segment || segment === '.') return;
    if (segment === '..') {
      parts.pop();
      return;
    }
    parts.push(segment);
  });
  return `/${parts.join('/')}`;
}
export function isExplorerPathLike(value: string): boolean {
  const text = String(value || '').trim();
  return (
    text.startsWith('/') || text.startsWith('./') || text.startsWith('../') || text.includes('/')
  );
}

export function resolveExplorerPathCandidate(value: string, currentPath: string): string {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.startsWith('/')) return normalizeExplorerAbsolutePath(text);
  const basePath = normalizeExplorerAbsolutePath(currentPath);
  if (!basePath) return '';
  return normalizeExplorerAbsolutePath(`${basePath.replace(/\/+$/, '')}/${text}`);
}

export function buildExplorerBreadcrumbs(
  path: string,
  homePath = '/',
  absolute = false
): ExplorerBreadcrumb[] {
  const normalized = normalizeExplorerAbsolutePath(path);
  if (!normalized) return [];
  const home = normalizeExplorerAbsolutePath(homePath) || '/';
  const pathParts = normalized.split('/').filter(Boolean);
  const homeParts = home.split('/').filter(Boolean);
  const startsAtHome = !absolute && homeParts.every((part, index) => pathParts[index] === part);
  const relativeParts = startsAtHome ? pathParts.slice(homeParts.length) : pathParts;
  const crumbs: ExplorerBreadcrumb[] = [
    {
      label: 'Home',
      path: home,
      // Original Home is always a navigation control, including filesystem root.
      current: false,
    },
  ];
  let currentPath = startsAtHome ? home : '';
  relativeParts.forEach((part, index) => {
    currentPath = `${currentPath.replace(/\/$/, '')}/${part}`;
    crumbs.push({
      label: part,
      path: currentPath,
      current: index === relativeParts.length - 1,
    });
  });
  return crumbs;
}

export function buildExplorerNavigationIntent(input: {
  path: string;
  query?: string;
  reason: 'folder' | 'breadcrumb' | 'parent' | 'path' | 'query';
  context: ExplorerRouteContext;
}): ExplorerNavigationIntent {
  return {
    path: normalizeExplorerAbsolutePath(input.path),
    query: input.query || '',
    history: input.reason === 'query' ? 'replace' : 'push',
    context: input.context,
  };
}

// The folder Session page is a Host page; return_path brings Back to the
// exact Explorer location that opened it, as File Preview does.
export function buildFolderSessionsUrl(folderPath: string, returnPath: string): string {
  const params = new URLSearchParams({ folder: folderPath });
  if (returnPath) params.set('return_path', returnPath);
  return `/app/folder-sessions?${params.toString()}`;
}

export function mergeExplorerPages(
  current: ExplorerFolderPage,
  next: ExplorerFolderPage
): ExplorerFolderPage {
  if (current.path !== next.path) return next;
  const entries = new Map<string, ExplorerEntry>();
  current.entries.forEach((entry) => entries.set(`${entry.kind}:${entry.path}`, entry));
  next.entries.forEach((entry) => entries.set(`${entry.kind}:${entry.path}`, entry));
  return {
    ...next,
    entries: [...entries.values()],
    offset: 0,
  };
}
