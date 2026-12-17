import type {
  OysterunPreviewFile,
  OysterunPreviewFileResponse,
  OysterunPreviewKind,
  OysterunPreviewMode,
  OysterunPreviewRequestAdapter,
} from './types';

export const OYSTERUN_PREVIEW_DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const OYSTERUN_PREVIEW_DOWNLOAD_LIMIT_LABEL = '50 MiB';

const renderedKinds = new Set<OysterunPreviewKind>(['markdown', 'html', 'image', 'code']);

export const isRenderedPreviewKind = (kind: OysterunPreviewKind): boolean =>
  renderedKinds.has(kind);

export const normalizePreviewMode = (
  requestedMode: OysterunPreviewMode,
  file: Pick<OysterunPreviewFile, 'previewKind' | 'textAvailable'>
): OysterunPreviewMode => {
  if (!file.textAvailable) return 'rendered';
  if (requestedMode === 'edit') return 'edit';
  if (requestedMode === 'raw') return 'raw';
  return isRenderedPreviewKind(file.previewKind) ? 'rendered' : 'raw';
};

// Edit is an in-surface transition. Legacy preview routes only accepted raw as
// an external mode; every other query value opened the normal rendered view.
export const normalizePreviewRouteMode = (value: string | null): OysterunPreviewMode =>
  value === 'raw' ? 'raw' : 'rendered';

export const getPreviewKindLabel = (kind: OysterunPreviewKind): string => {
  switch (kind) {
    case 'markdown':
      return 'Markdown';
    case 'html':
      return 'HTML';
    case 'image':
      return 'Image';
    case 'code':
      return 'Code';
    case 'pdf':
      return 'PDF';
    case 'unsupported':
      return 'Binary';
    default:
      return 'Text';
  }
};

export const formatPreviewBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** unit;
  return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
};

const basename = (path: string): string => path.split('/').filter(Boolean).pop() || 'File Preview';

export const buildPreviewFile = (
  requestedPath: string,
  response: OysterunPreviewFileResponse,
  request: Pick<OysterunPreviewRequestAdapter, 'resolveAssetUrl'>
): OysterunPreviewFile => {
  const path = response.path || requestedPath;
  const previewKind = response.preview_kind || 'text';
  const rootPath = response.asset_root_path || '';
  const relativePath = response.asset_relative_path || '';
  const mayUseAsset = ['markdown', 'html', 'image'].includes(previewKind);
  return {
    path,
    name: response.name || basename(path),
    sizeBytes: Number(response.size_bytes || 0),
    truncated: response.truncated === true,
    content: typeof response.content === 'string' ? response.content : '',
    previewKind,
    contentType: response.content_type || 'text/plain; charset=utf-8',
    language: response.language || undefined,
    textAvailable: response.text_available !== false,
    linkAnnotations: Array.isArray(response.link_annotations) ? response.link_annotations : [],
    assetUrl:
      mayUseAsset && rootPath && relativePath
        ? request.resolveAssetUrl(rootPath, relativePath)
        : undefined,
    unsupportedReason: response.unsupported_reason || undefined,
  };
};

export type OysterunPreviewDownloadBlock =
  | 'loading'
  | 'preview_error'
  | 'missing_path'
  | 'file_download_size_limit'
  | undefined;

export const getPreviewDownloadBlock = ({
  loading,
  error,
  path,
  sizeBytes,
}: {
  loading: boolean;
  error?: string;
  path: string;
  sizeBytes: number;
}): OysterunPreviewDownloadBlock => {
  if (loading) return 'loading';
  if (error) return 'preview_error';
  if (!path) return 'missing_path';
  if (sizeBytes > OYSTERUN_PREVIEW_DOWNLOAD_MAX_BYTES) return 'file_download_size_limit';
  return undefined;
};

export const countPreviewMatches = (
  content: string,
  query: string,
  caseSensitive: boolean
): number => {
  if (!query) return 0;
  const source = caseSensitive ? content : content.toLocaleLowerCase();
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  let count = 0;
  let cursor = 0;
  while (cursor <= source.length - needle.length) {
    const index = source.indexOf(needle, cursor);
    if (index === -1) break;
    count += 1;
    cursor = index + Math.max(needle.length, 1);
  }
  return count;
};
