export type ExplorerEntryKind = 'directory' | 'file';

export type ExplorerEntry = {
  name: string;
  path: string;
  kind: ExplorerEntryKind;
  has_oysterun_config?: boolean;
  size_bytes?: number | null;
};
export type ExplorerFolderPage = {
  path: string;
  parent?: string | null;
  entries: ExplorerEntry[];
  offset: number;
  limit: number;
  has_more: boolean;
  next_offset?: number | null;
  returned_count?: number;
  matched_count?: number;
  scan_truncated?: boolean;
  warning?: string | null;
};

export type ExplorerBrowseConsumer = 'explorer' | 'folder-picker' | 'autocomplete' | 'unknown';

export type ExplorerFolderRequest = {
  path: string;
  query: string;
  offset: number;
  limit: number;
  consumer?: ExplorerBrowseConsumer;
  entry?: boolean;
  signal?: AbortSignal;
};

export type ExplorerPathValidation =
  | {
      status: 'valid_directory';
      path: string;
    }
  | {
      status: 'valid_file';
      path: string;
      parent_path: string;
    };

export type ExplorerRouteContext = {
  sessionId: string;
  roomId?: string | null;
  origin: 'chat' | 'standalone';
  returnPath?: string | null;
  focusEventId?: string | null;
};

export type ExplorerNavigationIntent = {
  path: string;
  query: string;
  history: 'push' | 'replace';
  context: ExplorerRouteContext;
};

export type ExplorerClipboardKind = 'path' | 'content';

export type ExplorerHostAdapter = {
  readFolder(request: ExplorerFolderRequest): Promise<ExplorerFolderPage>;
  validateFolder?(path: string, signal?: AbortSignal): Promise<ExplorerPathValidation>;
  openPermissionsSettings?(): Promise<void>;
  createFolder(input: { parentPath: string; folderName: string }): Promise<{
    path: string;
    folderName?: string;
  }>;
  copyDemoAgent(input: { parentPath: string }): Promise<{ path: string }>;
  readFileText?(path: string, signal?: AbortSignal): Promise<{ text: string }>;
};

export type ExplorerCallbacks = {
  navigate(intent: ExplorerNavigationIntent): void | Promise<void>;
  rememberPath?(path: string, context: ExplorerRouteContext): void;
  openFilePreview(
    path: string,
    context: ExplorerRouteContext,
    options?: { parentPath?: string }
  ): void | Promise<void>;
  insertPathToComposer?(path: string, context: ExplorerRouteContext): void | Promise<void>;
  openSessionSetup?(path: string, context: ExplorerRouteContext): void | Promise<void>;
  // Folder-row ▶ owner. A surface that supplies it decides between the folder
  // Session page and Session Setup; otherwise the row ▶ opens Session Setup.
  openFolderStart?(path: string, context: ExplorerRouteContext): void | Promise<void>;
  returnToChat?(context: ExplorerRouteContext): void | Promise<void>;
  copyText(text: string, kind: ExplorerClipboardKind): void | Promise<void>;
  notify?(message: string, error?: boolean): void;
};

export type ExplorerViewHandle = {
  openCreateFolder(): void;
  copyDemoAgent(): Promise<void>;
};
