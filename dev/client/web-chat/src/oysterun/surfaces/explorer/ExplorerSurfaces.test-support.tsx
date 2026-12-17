import React from 'react';

// Test seam for the three Explorer surfaces: Host client, adapter and status.
export const getOysterunRouteCPathMemory = () => ({ explorerPath: '' });
export const rememberOysterunRouteCExplorerPath = () => undefined;
export const oysterunHostPageErrorText = (reason: unknown) =>
  reason && typeof reason === 'object' && 'data' in reason &&
  (reason as { data?: { error?: unknown } }).data?.error
    ? String((reason as { data: { error: unknown } }).data.error)
    : reason instanceof Error
      ? reason.message
      : String(reason);
// Host reads used by the surfaces; tests set the History collection rows.
export const hostFixture: { rows: unknown[]; fail: string; requests: string[] } = {
  rows: [],
  fail: '',
  requests: [],
};
export const shellNotices: string[] = [];
export const showOysterunShellNotice = (message: string) => {
  shellNotices.push(message);
};
export const requestOysterunSessionSurface = async (path: string, init: { body?: string } = {}) => {
  hostFixture.requests.push(path);
  if (path === '/agents/catalog') return { roots: { home: '/', default: '/fixture/root' } };
  if (hostFixture.fail) throw new Error(hostFixture.fail);
  if (path === '/dev/folders/validate') {
    const requested = JSON.parse(init.body || '{}').path as string;
    return { status: 'valid_directory', path: requested.replace('/fixture/', '/real/') };
  }
  if (path === '/sessions/collection?view=all') return { rows: hostFixture.rows };
  if (path.startsWith('/sessions/history?')) {
    const query = new URL(path, 'https://synthetic.invalid').searchParams;
    const folder = query.get('folder');
    const sessions = (hostFixture.rows as Array<{ kind?: string; agent_folder_real_path?: string | null }>).filter(
      (row) => row.kind === 'history' && row.agent_folder_real_path === folder
    );
    return { sessions, folder_real_path: folder, limit: 30 };
  }
  throw new Error(`unexpected Host read ${path}`);
};
export const getOysterunCurrentSessionFolder = async () => '/fixture/root';
export const getOysterunHostSessionChatPath = () => '/app/sessions/s1/chat';
export const getOysterunHostSessionIdFromPathname = (pathname: string) =>
  pathname.match(/^\/app\/sessions\/([^/]+)\//)?.[1] ?? null;
export const SessionSurfaceStatus = () => <div data-testid="surface-status" />;
export const createExplorerHostAdapter = () => ({
  readFolder: async ({ path }: { path: string }) => ({
    path,
    parent: '/fixture',
    entries: [
      { name: 'agent-a', path: `${path}/agent-a`, kind: 'directory' },
      { name: 'notes.md', path: `${path}/notes.md`, kind: 'file' },
    ],
    offset: 0,
    limit: 100,
    has_more: false,
  }),
  createFolder: async () => ({ path: '/fixture/root/new' }),
  copyDemoAgent: async () => ({ path: '/fixture/root/demo' }),
});
