// P421 (Owner 2026-11-11): the nine tiles of the sidebar OYSTERUN block, in
// their 3×3 order, and which tile marks the page shown in the main area.
// P529 (Owner 2026-11-14): the first row is New Session | Explorer | Full Text
// Search, the last shown on two lines.
import { isOysterunMessageSearchPath } from './messageSearchPaths';

export type OysterunFunctionTileId =
  | 'search'
  | 'new-session'
  | 'explorer'
  | 'scheduler'
  | 'mail'
  | 'web'
  | 'preferences'
  | 'terminal'
  | 'usage';

export const OYSTERUN_FUNCTION_TILES: ReadonlyArray<{
  id: OysterunFunctionTileId;
  label: string;
  lines?: readonly [string, string];
  path?: string;
}> = [
  { id: 'new-session', label: 'New Session', path: '/app/session-setup' },
  { id: 'explorer', label: 'Explorer', path: '/app/explorer' },
  { id: 'search', label: 'Full Text Search', lines: ['Full Text', 'Search'] },
  { id: 'scheduler', label: 'Scheduler', path: '/app/scheduler' },
  { id: 'mail', label: 'Mail', path: '/app/mail' },
  { id: 'web', label: 'Web', path: '/app/web' },
  { id: 'preferences', label: 'Host Preferences', path: '/app/settings' },
  { id: 'terminal', label: 'Terminal', path: '/app/terminal' },
  { id: 'usage', label: 'Usage', path: '/app/usage' },
];

export const OYSTERUN_FUNCTION_BLOCK_COLUMNS = 3;
export const OYSTERUN_FUNCTION_BLOCK_HEADER_KEY = 'block:header';
export const oysterunFunctionTileKey = (id: OysterunFunctionTileId) => `block:${id}`;

// The tile of the page shown in the main area; its second-level pages count
// for it. Chat and the Session's own pages mark no tile.
export function getOysterunActiveFunctionTile(
  pathname: string,
  search: string
): OysterunFunctionTileId | null {
  if (isOysterunMessageSearchPath(pathname)) {
    return new URLSearchParams(search).get('entry') === 'all' ? 'search' : null;
  }
  if (/^\/app\/session-setup\/?$/.test(pathname)) return 'new-session';
  if (/^\/app\/folder-picker\/?$/.test(pathname)) {
    const params = new URLSearchParams(search);
    const target = params.get('target');
    const returnPath = params.get('return_path') || '';
    if (target === 'host-default-browse-path' || /^\/app\/settings(?:[/?]|$)/.test(returnPath)) {
      return 'preferences';
    }
    if (target === 'create-agent-folder' || /^\/app\/session-setup(?:[/?]|$)/.test(returnPath)) {
      return 'new-session';
    }
    return null;
  }
  if (/^\/app\/(explorer|folder-sessions)\/?$/.test(pathname)) return 'explorer';
  if (/^\/app\/scheduler(\/|$)/.test(pathname)) return 'scheduler';
  if (/^\/app\/mail(\/|$)/.test(pathname)) return 'mail';
  if (/^\/app\/(web|browser)\/?$/.test(pathname)) return 'web';
  if (/^\/app\/(settings|host-preferences)(\/|$)/.test(pathname)) return 'preferences';
  if (/^\/app\/terminal\/?$/.test(pathname)) return 'terminal';
  if (/^\/app\/(usage|tool-detail)\/?$/.test(pathname)) return 'usage';
  return null;
}
