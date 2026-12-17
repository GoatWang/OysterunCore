import type {
  OysterunPreviewClipboardAdapter,
  OysterunPreviewNavigationAdapter,
  OysterunPreviewRequestAdapter,
  OysterunPreviewRoute,
} from '../../preview/types';
import {
  buildOysterunDevFsContentUrl,
  requestOysterunSessionSurface,
  requestOysterunSessionSurfaceDownload,
} from '../../OysterunHostClient';

const routeUrl = (route: OysterunPreviewRoute): string => {
  const params = new URLSearchParams({ path: route.path, mode: route.mode });
  if (route.returnPath) params.set('return_path', route.returnPath);
  if (!route.sessionId) return `/app/file-preview?${params.toString()}`;
  return `/app/sessions/${encodeURIComponent(route.sessionId)}/file-preview?${params.toString()}`;
};

const cleanRouteText = (value: unknown): string => String(value ?? '').trim();

const normalizePreviewMode = (value: unknown): 'raw' | 'rendered' =>
  value === 'raw' ? 'raw' : 'rendered';

const normalizeSessionId = (value: unknown): string => {
  try {
    return cleanRouteText(decodeURIComponent(String(value ?? '')));
  } catch {
    return '';
  }
};

const buildPreviewPathWithoutReturn = (route: OysterunPreviewRoute): string => {
  const sessionId = normalizeSessionId(route.sessionId);
  if (!cleanRouteText(route.path)) return '';
  const params = new URLSearchParams({
    path: cleanRouteText(route.path),
    mode: normalizePreviewMode(route.mode),
  });
  return sessionId
    ? `/app/sessions/${encodeURIComponent(sessionId)}/file-preview?${params.toString()}`
    : `/app/file-preview?${params.toString()}`;
};

const returnSessionId = (url: URL): string => {
  const parts = url.pathname.split('/').filter(Boolean);
  return parts.length >= 3 && parts[0] === 'app' && parts[1] === 'sessions'
    ? normalizeSessionId(parts[2])
    : '';
};

const isKnownPreviewReturn = (url: URL, pathname: string): boolean => {
  if (pathname === '/app' || pathname === '/app/sessions') return true;
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] !== 'app') return false;
  if (parts[1] === 'sessions') {
    if (parts.length < 3 || parts.length > 4 || !normalizeSessionId(parts[2])) return false;
    if (parts.length === 3) return true;
    if (['chat', 'profile', 'loop', 'explorer'].includes(parts[3])) return true;
    return parts[3] === 'file-preview' && Boolean(cleanRouteText(url.searchParams.get('path')));
  }
  if (parts.length === 2) {
    if (
      [
        'scheduler',
        'web',
        'mail',
        'explorer',
        'session-setup',
        'settings',
        'change-password',
        'terminal',
      ].includes(parts[1])
    ) {
      return true;
    }
    if (parts[1] === 'file-preview') {
      return Boolean(cleanRouteText(url.searchParams.get('path')));
    }
    if (parts[1] === 'folder-picker') {
      return Boolean(cleanRouteText(url.searchParams.get('target')));
    }
    if (parts[1] === 'agent-profile' || parts[1] === 'session-loop') {
      return Boolean(cleanRouteText(url.searchParams.get('session_id')));
    }
    if (parts[1] === 'tool-detail') {
      return (
        Boolean(cleanRouteText(url.searchParams.get('session_id'))) &&
        Boolean(cleanRouteText(url.searchParams.get('group_id')))
      );
    }
    return false;
  }
  return parts[1] === 'mail' && parts.length === 3;
};

const normalizePreviewReturnCandidate = (
  url: URL,
  pathname: string,
  route: OysterunPreviewRoute,
  omitReturnPath: boolean,
  depth: number
): string => {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] === 'app' && parts[1] === 'sessions' && parts[3] === 'file-preview') {
    const sessionId = normalizeSessionId(parts[2]);
    const previewPath = cleanRouteText(url.searchParams.get('path'));
    const mode = normalizePreviewMode(url.searchParams.get('mode'));
    const nested = omitReturnPath
      ? ''
      : // Nested Preview return paths are normalized recursively with a bounded depth.
        // eslint-disable-next-line no-use-before-define
        normalizePreviewReturnPath(
          url.searchParams.get('return_path') ?? '',
          { ...route, sessionId, path: previewPath, mode },
          depth + 1
        );
    const params = new URLSearchParams({ path: previewPath, mode });
    if (nested) params.set('return_path', nested);
    return `/app/sessions/${encodeURIComponent(sessionId)}/file-preview?${params.toString()}`;
  }
  if (pathname === '/app/file-preview') {
    const previewPath = cleanRouteText(url.searchParams.get('path'));
    const mode = normalizePreviewMode(url.searchParams.get('mode'));
    const nested = omitReturnPath
      ? ''
      : // Nested Preview return paths are normalized recursively with a bounded depth.
        // eslint-disable-next-line no-use-before-define
        normalizePreviewReturnPath(
          url.searchParams.get('return_path') ?? '',
          { ...route, sessionId: '', path: previewPath, mode },
          depth + 1
        );
    const params = new URLSearchParams({ path: previewPath, mode });
    if (nested) params.set('return_path', nested);
    return `/app/file-preview?${params.toString()}`;
  }
  return `${pathname}${url.search}`;
};

const normalizePreviewReturnPath = (
  value: string,
  route: OysterunPreviewRoute,
  depth = 0
): string => {
  const rawPath = cleanRouteText(value);
  if (!rawPath || depth > 4) return '';
  let candidate: URL;
  try {
    candidate = new URL(rawPath, window.location.origin);
  } catch {
    return '';
  }
  const sameOrigin = candidate.origin === window.location.origin;
  if (!sameOrigin) return '';
  const pathname = candidate.pathname.replace(/\/+$/, '') || '/';
  if (pathname !== '/app' && !pathname.startsWith('/app/')) return '';
  if (pathname === '/app/browser' || !isKnownPreviewReturn(candidate, pathname)) return '';
  const routeSessionId = normalizeSessionId(route.sessionId);
  const candidateSessionId = returnSessionId(candidate);
  if (routeSessionId && candidateSessionId && candidateSessionId !== routeSessionId) return '';
  const normalizedCandidate = normalizePreviewReturnCandidate(
    candidate,
    pathname,
    route,
    false,
    depth
  );
  const candidateWithoutReturn = normalizePreviewReturnCandidate(
    candidate,
    pathname,
    route,
    true,
    depth
  );
  return candidateWithoutReturn === buildPreviewPathWithoutReturn(route) ? '' : normalizedCandidate;
};

export const oysterunPreviewRequestAdapter: OysterunPreviewRequestAdapter = {
  read(path) {
    return requestOysterunSessionSurface(`/dev/file?${new URLSearchParams({ path }).toString()}`);
  },
  async readFullText(path) {
    const result = await requestOysterunSessionSurface<{
      content?: string;
      text?: string;
    }>(`/dev/file-text?${new URLSearchParams({ path }).toString()}`);
    return result.content ?? result.text ?? '';
  },
  async save(path, content) {
    await requestOysterunSessionSurface('/dev/file', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    });
  },
  download(path) {
    return requestOysterunSessionSurfaceDownload(
      `/dev/file-download?${new URLSearchParams({ path }).toString()}`
    );
  },
  resolveAssetUrl(rootPath, relativePath) {
    return buildOysterunDevFsContentUrl(rootPath, relativePath);
  },
};

export function createOysterunPreviewNavigationAdapter(navigate: {
  (path: string, options?: { replace?: boolean; state?: unknown }): void;
  (delta: number): void;
}): OysterunPreviewNavigationAdapter {
  return {
    replaceMode(route) {
      navigate(routeUrl(route), {
        replace: true,
        ...(route.returnViaHistory ? { state: { oysterunPreviewReturnViaHistory: true } } : {}),
      });
    },
    returnToSource(route) {
      if (route.returnViaHistory) {
        navigate(-1);
        return;
      }
      const fallback = route.sessionId
        ? `/app/sessions/${encodeURIComponent(route.sessionId)}/explorer`
        : '/app/explorer';
      navigate(normalizePreviewReturnPath(route.returnPath ?? '', route) || fallback);
    },
    insertPath(path, route) {
      if (!route.sessionId) throw new Error('Session Preview requires a Session id.');
      const chat = new URL(
        `/app/sessions/${encodeURIComponent(route.sessionId)}/chat`,
        window.location.origin
      );
      chat.searchParams.set('insert_path', path);
      navigate(`${chat.pathname}${chat.search}`);
    },
  };
}

export const oysterunPreviewClipboardAdapter: OysterunPreviewClipboardAdapter = {
  writeText(value) {
    return navigator.clipboard.writeText(value);
  },
};
