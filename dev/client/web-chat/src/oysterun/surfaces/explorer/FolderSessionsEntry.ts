import { requestOysterunSessionSurface } from '../../OysterunHostClient';

type FolderValidation = { path?: string };
type FolderHistoryResponse = { sessions?: Array<{ session_id?: string }> };

// P817: Query Host-retained stopped session history for this specific folder
// (up to 30 newest stopped Sessions per folder, independent of the 100-item
// sidebar Stopped Sessions cap).
export async function folderHasRetainedHistory(path: string): Promise<boolean> {
  const folder = await requestOysterunSessionSurface<FolderValidation>('/dev/folders/validate', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
  const realPath = String(folder.path ?? '').trim();
  if (!realPath) throw new Error('Folder validation did not return a real path.');
  const history = await requestOysterunSessionSurface<FolderHistoryResponse>(
    `/sessions/history?folder=${encodeURIComponent(realPath)}&include_previews=0`,
    { method: 'GET' }
  );
  if (!Array.isArray(history.sessions)) {
    throw new Error('Folder session history did not return sessions.');
  }
  return history.sessions.length > 0;
}
