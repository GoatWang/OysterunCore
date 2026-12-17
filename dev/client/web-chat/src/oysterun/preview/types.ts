import type { ReactNode } from 'react';

export type OysterunPreviewMode = 'rendered' | 'raw' | 'edit';

export type OysterunPreviewKind = 'markdown' | 'html' | 'image' | 'code' | 'text' | 'pdf' | 'unsupported';

export type OysterunPreviewRoute = {
  sessionId?: string;
  path: string;
  mode: OysterunPreviewMode;
  returnPath?: string;
  returnViaHistory?: boolean;
};

export type OysterunPreviewLinkAnnotation = {
  kind?: string;
  source?: string;
  display_text?: string;
  path_display_text?: string;
  target?: string;
  open_mode?: string;
  start_utf16?: number;
  end_utf16?: number;
};

export type OysterunPreviewFile = {
  path: string;
  name: string;
  sizeBytes: number;
  truncated: boolean;
  content: string;
  previewKind: OysterunPreviewKind;
  contentType: string;
  language?: string;
  textAvailable: boolean;
  linkAnnotations: OysterunPreviewLinkAnnotation[];
  assetUrl?: string;
  unsupportedReason?: string;
};

export type OysterunPreviewFileResponse = {
  path?: string;
  name?: string;
  size_bytes?: number;
  truncated?: boolean;
  content?: string;
  preview_kind?: OysterunPreviewKind;
  content_type?: string;
  language?: string | null;
  text_available?: boolean;
  link_annotations?: OysterunPreviewLinkAnnotation[];
  asset_root_path?: string | null;
  asset_relative_path?: string | null;
  unsupported_reason?: string;
};

export type OysterunPreviewDownload = {
  blob: Blob;
  contentType: string;
};

export type OysterunPreviewRequestAdapter = {
  read(path: string): Promise<OysterunPreviewFileResponse>;
  readFullText(path: string): Promise<string>;
  save(path: string, content: string): Promise<void>;
  download(path: string): Promise<OysterunPreviewDownload>;
  resolveAssetUrl(rootPath: string, relativePath: string): string;
};

export type OysterunPreviewNavigationAdapter = {
  replaceMode(route: OysterunPreviewRoute): void | Promise<void>;
  returnToSource(route: OysterunPreviewRoute): void | Promise<void>;
  insertPath(path: string, route: OysterunPreviewRoute): void | Promise<void>;
};

export type OysterunPreviewClipboardAdapter = {
  writeText(value: string): Promise<void>;
};

export type OysterunPreviewMarkdownRenderInput = {
  content: string;
  assetUrl?: string;
  linkAnnotations: OysterunPreviewLinkAnnotation[];
  query: string;
  caseSensitive: boolean;
  currentMatch: number;
};

export type OysterunPreviewRendererAdapter = {
  renderMarkdown(input: OysterunPreviewMarkdownRenderInput): ReactNode;
  highlightCode?(element: HTMLElement): void;
  renderCode?(input: { content: string; language?: string; query: string; caseSensitive: boolean; currentMatch: number }): ReactNode;
};

export type OysterunPreviewNotice = {
  message: string;
  error?: boolean;
};

export type OysterunPreviewSurfaceProps = {
  route: OysterunPreviewRoute;
  request: OysterunPreviewRequestAdapter;
  navigation: OysterunPreviewNavigationAdapter;
  clipboard: OysterunPreviewClipboardAdapter;
  renderer: OysterunPreviewRendererAdapter;
  statusRegion?: ReactNode;
  /** Standalone shell adapter; absent for the accepted Session presentation. */
  presentation?: { classNames: Record<string, string>; searchVisibleContent?: boolean; formatError?: (cause: Error) => string };
  onNotice?(notice: OysterunPreviewNotice): void;
  /** P688: opens a link the user clicked in an HTML preview; absent, the HTML keeps its own link behavior. */
  onFrameLink?(link: { href: string; newTab: boolean }): void;
};
