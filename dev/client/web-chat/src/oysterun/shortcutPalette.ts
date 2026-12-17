import type { OysterunSessionSwitcherRow } from './OysterunHostClient';
import { groupRunningSessionsByPrimaryTag } from '../../../session-data/session-tag-groups.mjs';

export type OysterunShortcutPaletteMode = 'sessions' | 'commands';

export type OysterunShortcutCommandId =
  | 'in-chat-explorer'
  | 'open-new-session'
  | 'open-explorer'
  | 'open-full-text-search'
  | 'open-scheduler'
  | 'open-mail'
  | 'open-web'
  | 'open-host-preferences'
  | 'open-terminal'
  | 'open-token-usage'
  | 'change-password'
  | 'logout'
  | 'pinned'
  | 'search'
  | 'loop'
  | 'profile'
  | 'toggle-sidebar'
  | 'focus-sidebar'
  | 'switch-session'
  | 'focus-composer'
  | 'jump-latest'
  | 'focus-messages'
  | 'website'
  | 'restart-session'
  | 'stop-session'
  | 'switch-model';

export type OysterunShortcutCommand = {
  id: OysterunShortcutCommandId;
  label: string;
  detail?: string;
  shortcut?: string;
  glyph: string;
  danger?: boolean;
};

// P533: one command for every OYSTERUN function tile. These are Host-wide,
// so the same list is available on Chat and function pages.
export const OYSTERUN_FUNCTION_PALETTE_COMMANDS: readonly OysterunShortcutCommand[] = [
  { id: 'open-new-session', label: 'Open New Session', glyph: '+' },
  { id: 'open-explorer', label: 'Open Explorer', glyph: '▣' },
  { id: 'open-full-text-search', label: 'Open Full Text Search', shortcut: 'PRIMARY_SHIFT_F', glyph: '⌕' },
  { id: 'open-scheduler', label: 'Open Scheduler', glyph: '◷' },
  { id: 'open-mail', label: 'Open Mail', glyph: '✉' },
  { id: 'open-web', label: 'Open Web', glyph: '◎' },
  { id: 'open-host-preferences', label: 'Open Host Preferences', glyph: '⚙' },
  { id: 'open-terminal', label: 'Open Terminal', glyph: '›_' },
  { id: 'open-token-usage', label: 'Open Usage', glyph: '◉' },
];

// P537: the same Host-account actions as the sidebar ☰ menu, available from
// both Chat and function pages.
export const OYSTERUN_ACCOUNT_PALETTE_COMMANDS: readonly OysterunShortcutCommand[] = [
  { id: 'change-password', label: 'Change Password', glyph: '●' },
  { id: 'logout', label: 'Logout', glyph: '↪', danger: true },
];

const normalized = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .trim();

export function sessionShortcutSearchText(row: OysterunSessionSwitcherRow): string {
  const folderName = String(row.agent_folder || '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop();
  return normalized(
    [
      row.session_name,
      ...(Array.isArray(row.tags) ? row.tags : []),
      folderName,
      row.runtime,
      row.model,
    ].join(' ')
  );
}

export function filterShortcutSessions(
  rows: readonly OysterunSessionSwitcherRow[],
  query: string
): OysterunSessionSwitcherRow[] {
  const input = normalized(query);
  const terms = input.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...rows];

  return rows
    .map((row, index) => {
      const name = normalized(row.session_name);
      const sessionId = normalized(row.session_id);
      const nonIdText = sessionShortcutSearchText(row);
      const matches = terms.every(
        (term) =>
          nonIdText.includes(term) || (term.length >= 4 && sessionId.startsWith(term))
      );
      if (!matches) return undefined;

      let rank = 3;
      if (name === input) rank = 0;
      else if (name.startsWith(input)) rank = 1;
      else if (terms.every((term) => name.includes(term))) rank = 2;
      return { row, index, rank };
    })
    .filter((match): match is NonNullable<typeof match> => Boolean(match))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ row }) => row);
}

export function filterShortcutCommands(
  commands: readonly OysterunShortcutCommand[],
  query: string
): OysterunShortcutCommand[] {
  const input = normalized(query);
  const terms = input.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...commands];
  return commands
    .map((command, index) => {
      const label = normalized(command.label);
      const text = normalized(`${command.label} ${command.detail ?? ''}`);
      if (!terms.every((term) => text.includes(term))) return undefined;
      let rank = 3;
      if (label === input) rank = 0;
      else if (label.startsWith(input)) rank = 1;
      else if (terms.every((term) => label.includes(term))) rank = 2;
      return { command, index, rank };
    })
    .filter((match): match is NonNullable<typeof match> => Boolean(match))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ command }) => command);
}

const READ_ONLY_CHAT_COMMANDS = new Set<OysterunShortcutCommandId>([
  'search',
  'website',
  'toggle-sidebar',
  'focus-sidebar',
  'switch-session',
  ...OYSTERUN_FUNCTION_PALETTE_COMMANDS.map((command) => command.id),
  ...OYSTERUN_ACCOUNT_PALETTE_COMMANDS.map((command) => command.id),
  'jump-latest',
  'focus-messages',
]);

export function filterShortcutCommandsForReadOnlyChat(
  commands: readonly OysterunShortcutCommand[]
): OysterunShortcutCommand[] {
  return commands.filter((command) => READ_ONLY_CHAT_COMMANDS.has(command.id));
}

// P421: a function page (Scheduler, Mail, Web, Search all Sessions…) does not
// list the commands that belong to one Session, as a stopped Session's Chat
// leaves some out. The Host-wide function-tile commands remain on every page.
const FUNCTION_PAGE_HIDDEN_COMMANDS = new Set<OysterunShortcutCommandId>([
  'in-chat-explorer',
  'loop',
  'profile',
  'pinned',
  'jump-latest',
  'focus-messages',
  'focus-composer',
  'restart-session',
  'stop-session',
  'search',
  // P516: switching the model belongs to one live Session.
  'switch-model',
]);

export function filterShortcutCommandsForFunctionPage(
  commands: readonly OysterunShortcutCommand[],
  { hasSession: _hasSession }: { hasSession: boolean }
): OysterunShortcutCommand[] {
  return commands.filter((command) => !FUNCTION_PAGE_HIDDEN_COMMANDS.has(command.id));
}

export function initialShortcutSessionIndex(
  rows: readonly OysterunSessionSwitcherRow[],
  currentSessionId: string
): number {
  if (rows.length < 2) return 0;
  const current = rows.findIndex((row) => row.session_id === currentSessionId);
  return current < 0 ? 0 : (current + 1) % rows.length;
}

export function moveShortcutSelection(index: number, count: number, delta: -1 | 1): number {
  if (count <= 0) return 0;
  return (Math.max(0, index) + delta + count) % count;
}

export type OysterunShortcutSessionGroup = {
  /** The Tag, as in the sidebar; null for the untagged Sessions, listed first without a heading. */
  label: string | null;
  rows: OysterunSessionSwitcherRow[];
};

// Owner Q1 A (ROUND_20261028 design): Cmd+P lists Sessions in the sidebar's Tag groups, also while
// searching; only groups with matches are shown and each count is its number of matches.
export function groupShortcutSessions(
  rows: readonly OysterunSessionSwitcherRow[]
): OysterunShortcutSessionGroup[] {
  const { untagged, groups } = groupRunningSessionsByPrimaryTag([...rows]);
  return [
    ...(untagged.length > 0 ? [{ label: null, rows: untagged }] : []),
    ...groups.map((group) => ({ label: group.label, rows: group.rows })),
  ];
}
