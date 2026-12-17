import type {
  ExplorerFolderPage,
  ExplorerHostAdapter,
  ExplorerPathValidation,
} from '../../explorer';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';

type FolderPageResponse = ExplorerFolderPage & {
  returned_count?: number;
};

type FileTextResponse = { content?: string; text?: string };

export const createExplorerHostAdapter = (): ExplorerHostAdapter => ({
  async readFolder(request) {
    const params = new URLSearchParams({
      path: request.path,
      offset: String(request.offset),
      limit: String(request.limit),
      consumer: request.consumer || 'unknown',
    });
    if (request.entry === true) params.set('entry', '1');
    if (request.query) params.set('q', request.query);
    return requestOysterunSessionSurface<FolderPageResponse>(`/dev/folders?${params.toString()}`, {
      method: 'GET',
      signal: request.signal,
    });
  },
  async validateFolder(path, signal) {
    return requestOysterunSessionSurface<ExplorerPathValidation>('/dev/folders/validate', {
      method: 'POST',
      signal,
      body: JSON.stringify({ path, allow_file: true }),
    });
  },
  async openPermissionsSettings() {
    await requestOysterunSessionSurface('/dev/open-permissions-settings', { method: 'POST' });
  },
  async createFolder({ parentPath, folderName }) {
    return requestOysterunSessionSurface<{ created_path: string; folder_name?: string }>(
      '/dev/folders/create',
      {
        method: 'POST',
        body: JSON.stringify({ parent_path: parentPath, folder_name: folderName }),
      }
    ).then((result) => ({ path: result.created_path, folderName: result.folder_name }));
  },
  async copyDemoAgent({ parentPath }) {
    return requestOysterunSessionSurface<{ copied_path: string }>('/dev/folders/demo-agent', {
      method: 'POST',
      body: JSON.stringify({ parent_path: parentPath, demo_id: 'oysterun-github-tracker' }),
    }).then((result) => ({ path: result.copied_path }));
  },
  async readFileText(path, signal) {
    const params = new URLSearchParams({ path });
    const result = await requestOysterunSessionSurface<FileTextResponse>(
      `/dev/file-text?${params.toString()}`,
      { method: 'GET', signal }
    );
    return { text: result.content ?? result.text ?? '' };
  },
});
